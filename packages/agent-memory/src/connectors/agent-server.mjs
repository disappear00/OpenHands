import {
  ConversationClient,
  AgentProfilesClient,
} from "@openhands/typescript-client/clients";
import { MemoryError } from "../client.mjs";
import { MICHO_EXECUTION_TAG } from "../companion-constants.mjs";
import {
  isConversationWorkspaceApproved,
  isWithinApprovedRoot,
} from "../path-authorization.mjs";
import {
  parseEventTimestamp,
  formatEventQueryTimestamp,
} from "./event-time.mjs";

const STREAM = "agent-server-reconcile";
const configuredClients = new WeakSet();
const profileClients = new WeakMap();
const id = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 512;
const pathId = (value) => id(value) && /^[A-Za-z0-9_-]+$/.test(value);
const time = (value) => parseEventTimestamp(value);
const approved = (source, sessionId) =>
  source.approvedSessions.mode === "all" ||
  source.approvedSessions.sessionIds.includes(sessionId);
const local = (host) => {
  try {
    const url = new URL(host);
    return (
      url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
};
const redact = (text) =>
  text
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+/gi, "Bearer [REDACTED]")
    .replace(
      /\b(?:api[_-]?key|access[_-]?token|password)\s*[:=]\s*[^\s,;]+/gi,
      "[REDACTED]",
    );
const visibleMessage = (event) =>
  event?.kind === "MessageEvent"
    ? event.llm_message
    : event?.kind === "ActionEvent" &&
        event.action?.kind === "FinishAction" &&
        typeof event.action.message === "string"
      ? {
          role: "assistant",
          content: [{ type: "text", text: event.action.message }],
        }
      : null;
const externalAssistant = (event) =>
  typeof event.sender === "string" &&
  event.sender.startsWith("external-assistant:");

/** Collector-owned clients always have the approved two-second drain bound. */
export function createAgentServerClient({ host, apiKey }) {
  if (!local(host)) throw new MemoryError("UNSUPPORTED_SOURCE");
  const client = new ConversationClient({ host, apiKey, timeout: 2000 });
  configuredClients.add(client);
  profileClients.set(
    client,
    new AgentProfilesClient({ host, apiKey, timeout: 2000 }),
  );
  return client;
}

function page(value) {
  if (
    !value ||
    !Array.isArray(value.items) ||
    !(value.next_page_id == null || id(value.next_page_id))
  )
    throw new MemoryError("UNSUPPORTED_SOURCE");
  return value;
}

/** A cursor contains only native identities/watermarks, never conversation text. */
function stateFor(source, cursor) {
  if (cursor === null)
    return {
      version: 1,
      sourceId: source.id,
      connectionId: source.connectionId,
      sessions: {},
    };
  try {
    const state = JSON.parse(cursor);
    if (
      state.version !== 1 ||
      state.sourceId !== source.id ||
      state.connectionId !== source.connectionId ||
      (state.liveSince !== undefined && !time(state.liveSince)) ||
      (state.allWorkspacesSince !== undefined &&
        !time(state.allWorkspacesSince)) ||
      !state.sessions ||
      typeof state.sessions !== "object" ||
      Array.isArray(state.sessions)
    )
      throw new Error();
    return state;
  } catch {
    throw new MemoryError("VALIDATION");
  }
}

/** Published typed calls only; no browser backend selection or native history files. */
export async function syncAgentServer({
  source,
  client,
  cursor,
  signal,
  scopeForConversation,
  getCurrentSource = () => source,
  now = () => Date.now(),
}) {
  if (
    source?.kind !== "agent_server" ||
    !configuredClients.has(client) ||
    !local(client?.host) ||
    typeof client.searchConversations !== "function" ||
    typeof client.searchEvents !== "function"
  )
    throw new MemoryError("UNSUPPORTED_SOURCE");
  if (!source.enabled) throw new MemoryError("FORBIDDEN");
  const eventTime = (value) => parseEventTimestamp(value, source.eventTimeZone);
  const check = () => {
    if (signal?.aborted) throw new MemoryError("UNAVAILABLE");
  };
  const roots = new Map();
  const authorize = (sessionId) => {
    const current = getCurrentSource();
    if (
      !current?.enabled ||
      current.id !== source.id ||
      current.kind !== source.kind ||
      current.connectionId !== source.connectionId ||
      (sessionId &&
        (!approved(current, sessionId) ||
          !isConversationWorkspaceApproved(current, roots.get(sessionId))))
    )
      throw new MemoryError("FORBIDDEN");
  };
  const call = async (method, ...args) => {
    check();
    const sessionId =
      method === "searchEvents" || method === "getEvent" ? args[0] : undefined;
    if (
      sessionId &&
      (!pathId(sessionId) || (method === "getEvent" && !pathId(args[1])))
    )
      throw new MemoryError("UNSUPPORTED_SOURCE");
    authorize(sessionId);
    const value = await client[method](...args);
    check();
    authorize(sessionId);
    return value;
  };
  const state = stateFor(source, cursor);
  const syncStartedAt = new Date(now()).toISOString();
  // Persist a source observation boundary, not a recency guess. A session
  // created after this boundary can have a live first question without warmup.
  state.liveSince ??= syncStartedAt;
  // Newly included workspaces may already have history when capture is enabled.
  if (source.captureAllWorkspaces === true)
    state.allWorkspacesSince ??= syncStartedAt;
  else delete state.allWorkspacesSince;
  const batch = {
    conversations: [],
    segments: [],
    messages: [],
    captureReports: [],
    streamId: STREAM,
    nextCursor: null,
  };
  let remaining = 50;
  let profileNames;
  try {
    let catalogPage;
    const catalogSeen = new Set();
    const conversationsSeen = new Set();
    do {
      const catalog = page(
        await call("searchConversations", {
          limit: 100,
          sort_order: "UPDATED_AT_DESC",
          ...(catalogPage ? { page_id: catalogPage } : {}),
        }),
      );
      for (const info of catalog.items) {
        if (info.tags?.[MICHO_EXECUTION_TAG]) continue;
        if (!pathId(info?.id)) throw new MemoryError("UNSUPPORTED_SOURCE");
        if (conversationsSeen.has(info.id)) continue;
        conversationsSeen.add(info.id);
        if (!remaining || !approved(source, info.id)) continue;
        const cwd = info.workspace?.working_dir;
        if (!isConversationWorkspaceApproved(source, cwd)) continue;
        roots.set(info.id, cwd);
        const selectedScope = scopeForConversation
          ? scopeForConversation(info)
          : source.scopeMappings?.find((mapping) => mapping.root === cwd)
              ?.scope;
        if (
          selectedScope &&
          !(selectedScope.kind === "personal"
            ? source.allowPersonal
            : selectedScope.kind === "project" &&
              source.allowedProjects.includes(selectedScope.projectId))
        )
          throw new MemoryError("FORBIDDEN");
        batch.conversations.push({
          sourceId: source.id,
          sessionId: info.id,
          title: redact(
            typeof info.title === "string"
              ? info.title
              : "Untitled conversation",
          ),
          projectId:
            selectedScope?.kind === "project" ? selectedScope.projectId : null,
          scopeMapping: selectedScope?.kind ?? "unmapped",
          cwd,
          activeBranchId: null,
        });
        const profileId = info.launched_agent_profile?.agent_profile_id;
        if (id(profileId)) {
          if (!profileNames) {
            check();
            authorize(info.id);
            try {
              const listed = await profileClients
                .get(client)
                .listAgentProfiles();
              profileNames = new Map(
                (Array.isArray(listed?.profiles) ? listed.profiles : [])
                  .filter(
                    (profile) =>
                      id(profile.id) && typeof profile.name === "string",
                  )
                  .map((profile) => [
                    profile.id,
                    redact([...profile.name].slice(0, 128).join("")),
                  ]),
              );
            } catch (error) {
              if (error?.status === 401 || error?.status === 403)
                throw new MemoryError(
                  error.status === 401 ? "UNAUTHORIZED" : "FORBIDDEN",
                );
              profileNames = new Map();
            }
            check();
            authorize(info.id);
          }
          batch.conversations.at(-1).agentIdentity = {
            id: profileId,
            name: profileNames.get(profileId) ?? "Unknown agent",
            version: null,
            protocolVersion: null,
          };
        }
        const segmentId = "agent-server-live";
        const capturedAt = new Date(now()).toISOString();
        const createdAt = eventTime(info.created_at);
        batch.segments.push({
          id: segmentId,
          sourceId: source.id,
          sessionId: info.id,
          kind: "live",
          captureEpochId: `agent-server:${info.id}`,
          archived: false,
          startedAt: createdAt ?? capturedAt,
        });
        const knownSession = Object.hasOwn(state.sessions, info.id);
        const prior = knownSession
          ? state.sessions[info.id]
          : { watermark: null, pending: null };
        const liveSince = isWithinApprovedRoot(source.approvedRoots, cwd)
          ? state.liveSince
          : state.allWorkspacesSince;
        if (
          !knownSession &&
          cursor !== null &&
          createdAt !== null &&
          liveSince !== undefined &&
          Date.parse(createdAt) > Date.parse(liveSince) &&
          Date.parse(createdAt) <= Date.parse(capturedAt)
        )
          prior.liveSince = liveSince;
        const previousWatermark = prior.watermark;
        const previousLiveSince = prior.liveSince;
        if (
          !prior ||
          !(prior.watermark === null || time(prior.watermark)) ||
          (prior.liveSince !== undefined && !time(prior.liveSince)) ||
          (prior.naiveClock !== undefined &&
            typeof prior.naiveClock !== "boolean") ||
          (prior.pending &&
            (!id(prior.pending.pageId) ||
              !(
                prior.pending.since === null || eventTime(prior.pending.since)
              )))
        )
          throw new MemoryError("VALIDATION");
        const since =
          prior.pending?.since ??
          (prior.watermark
            ? formatEventQueryTimestamp(
                new Date(Date.parse(prior.watermark) - 1000).toISOString(),
                prior.naiveClock ? source.eventTimeZone : undefined,
              )
            : null);
        const options = {
          limit: Math.min(25, remaining),
          sort_order: "TIMESTAMP_DESC",
          ...(since ? { timestamp__gte: since } : {}),
        };
        const head = page(await call("searchEvents", info.id, options));
        if (head.items.length > options.limit)
          throw new MemoryError("UNSUPPORTED_SOURCE");
        remaining -= head.items.length;
        // An explicitly observed empty session has no event watermark. Keep
        // its observation time so the first later question is not history.
        if (!head.items.length && !head.next_page_id && !prior.pending)
          prior.liveSince ??= syncStartedAt;
        let events = [...head.items];
        const newest =
          head.items
            .map((event) => eventTime(event.timestamp))
            .filter(Boolean)
            .sort()
            .at(-1) ?? prior.watermark;
        const newestEvent =
          newest === null
            ? undefined
            : head.items.find((event) => eventTime(event.timestamp) === newest);
        if (newestEvent)
          prior.naiveClock = !/(Z|[+-]\d\d:\d\d)$/.test(newestEvent.timestamp);
        if (!prior.pending && head.next_page_id)
          prior.pending = {
            pageId: head.next_page_id,
            since,
            watermark: newest,
          };
        else if (!prior.pending) prior.watermark = newest;
        if (prior.pending && remaining > 0) {
          const pendingId = prior.pending.pageId;
          const tailOptions = {
            limit: Math.min(25, remaining),
            sort_order: "TIMESTAMP_DESC",
            page_id: pendingId,
            ...(prior.pending.since
              ? { timestamp__gte: prior.pending.since }
              : {}),
          };
          const tail = page(await call("searchEvents", info.id, tailOptions));
          if (
            tail.items.length > tailOptions.limit ||
            tail.next_page_id === pendingId
          )
            throw new MemoryError("UNSUPPORTED_SOURCE");
          remaining -= tail.items.length;
          events.push(...tail.items);
          if (tail.next_page_id) prior.pending.pageId = tail.next_page_id;
          else {
            prior.watermark = prior.pending.watermark;
            prior.pending = null;
          }
        }
        // Published edit events are applied after their original, regardless of page ordering.
        events.sort(
          (a, b) =>
            String(a.timestamp ?? "").localeCompare(
              String(b.timestamp ?? ""),
            ) || String(a.id).localeCompare(String(b.id)),
        );
        const originals = new Map();
        const finalMessageId = ["finished", "idle"].includes(
          info.execution_status,
        )
          ? events
              .filter(
                (event) =>
                  visibleMessage(event)?.role === "assistant" &&
                  !externalAssistant(event),
              )
              .at(-1)?.id
          : undefined;
        function project(event, revision = event.id, editedText) {
          if (!id(event.id)) throw new MemoryError("UNSUPPORTED_SOURCE");
          const llm = visibleMessage(event);
          if (!llm || !["user", "assistant"].includes(llm.role)) return;
          if (llm.content !== undefined && !Array.isArray(llm.content))
            throw new MemoryError("UNSUPPORTED_SOURCE");
          const text =
            editedText ??
            (llm.content ?? [])
              .filter(
                (block) =>
                  block?.type === "text" && typeof block.text === "string",
              )
              .map((block) => block.text)
              .join("\n");
          if (!text) return;
          const sourceTime = eventTime(event.timestamp);
          const mode =
            previousWatermark === null
              ? sourceTime !== null &&
                previousLiveSince !== undefined &&
                Date.parse(sourceTime) > Date.parse(previousLiveSince) &&
                (createdAt === null ||
                  Date.parse(sourceTime) >= Date.parse(createdAt))
                ? "live"
                : "initial_sync"
              : sourceTime === null
                ? "unknown"
                : Date.parse(sourceTime) > Date.parse(previousWatermark)
                  ? "live"
                  : "backfill";
          batch.messages.push({
            sourceId: source.id,
            sessionId: info.id,
            segmentId,
            messageId: event.id,
            revision,
            role: llm.role,
            text: redact(text),
            sourceTime,
            capturedAt,
            identityKind: "provider",
            parentMessageId: id(event.parent_id) ? event.parent_id : null,
            branchId: null,
            historyKind: "live",
            ingestionMode: mode,
            completion: "complete",
            turnComplete:
              !externalAssistant(event) &&
              (event.action?.kind === "FinishAction" ||
                event.id === finalMessageId),
          });
        }
        for (const event of events) {
          if (
            event?.kind === "MessageEvent" &&
            (!event.llm_message ||
              !["user", "assistant", "system", "tool"].includes(
                event.llm_message.role,
              ))
          )
            throw new MemoryError("UNSUPPORTED_SOURCE");
          if (
            event?.kind === "ActionEvent" &&
            event.action?.kind === "FinishAction" &&
            typeof event.action.message !== "string"
          )
            throw new MemoryError("UNSUPPORTED_SOURCE");
          if (visibleMessage(event)) {
            project(event);
            originals.set(event.id, event);
          }
          if (event?.kind === "MessageEditEvent") {
            if (
              !id(event.id) ||
              !id(event.target_event_id) ||
              typeof event.text !== "string"
            )
              throw new MemoryError("UNSUPPORTED_SOURCE");
            const original =
              originals.get(event.target_event_id) ??
              (await call("getEvent", info.id, event.target_event_id));
            if (
              original?.id !== event.target_event_id ||
              visibleMessage(original)?.role !== "assistant"
            )
              continue;
            project(original);
            project(original, event.id, event.text);
          }
        }
        Object.defineProperty(state.sessions, info.id, {
          value: prior,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      catalogPage = catalog.next_page_id;
      if (catalogPage && catalogSeen.has(catalogPage))
        throw new MemoryError("UNSUPPORTED_SOURCE");
      if (catalogPage) catalogSeen.add(catalogPage);
    } while (catalogPage && remaining > 0);
    check();
    batch.nextCursor = JSON.stringify(state);
    batch.syncState =
      catalogPage ||
      Object.values(state.sessions).some((session) => session.pending)
        ? "syncing"
        : "ready";
    return batch;
  } catch (error) {
    if (error instanceof MemoryError) throw error;
    const code =
      error?.status === 401
        ? "UNAUTHORIZED"
        : error?.status === 403
          ? "FORBIDDEN"
          : [404, 405, 426].includes(error?.status)
            ? "UNSUPPORTED_SOURCE"
            : "UNAVAILABLE";
    throw new MemoryError(code);
  }
}
