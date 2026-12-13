import { createServer } from "node:http";
import { once } from "node:events";
import { searchConversations, getExcerpt } from "./search.mjs";
import { MemoryError } from "./client.mjs";
import {
  DEFAULT_COMPANION_SETTINGS,
  normalizeCompanionSettings,
} from "./emotional/companion.mjs";
import { companionSettingsValid } from "./emotional/settings.mjs";
import { validEventTimeZone } from "./connectors/event-time.mjs";
import {
  getMichoContext,
  searchCompanionEvents,
} from "./emotional/inline-companion.mjs";
import { authorizeConversation } from "./search.mjs";

const PREFIX = "/api/agent-memory/v1";
const MAX_BODY = 1024 * 1024;
const id = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 512;
const text = (value) => typeof value === "string";
const nullableId = (value) => value === null || id(value);
const timestamp = (value) =>
  text(value) &&
  /(Z|[+-]\d\d:\d\d)$/.test(value) &&
  Number.isFinite(Date.parse(value));
const shape = (value, fields, optional = []) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).every(
    (field) => fields.includes(field) || optional.includes(field),
  ) &&
  fields.every((field) => Object.hasOwn(value, field));
const publicIdentity = (value) =>
  shape(value, ["id", "name", "version", "protocolVersion"]) &&
  id(value.id) &&
  text(value.name) &&
  [...value.name].length <= 128 &&
  (value.version === null || text(value.version)) &&
  (value.protocolVersion === null ||
    (Number.isInteger(value.protocolVersion) && value.protocolVersion > 0));
const selected = (choice, sessionId) =>
  choice?.mode === "all" ||
  (choice?.mode === "selected" && choice.sessionIds.includes(sessionId));

function json(res, status, data) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(status === 204 ? undefined : JSON.stringify(data));
}

function body(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    const tooLarge = () => {
      req.removeListener("data", collect);
      req.resume();
      reject(new MemoryError("VALIDATION", 413));
    };
    function collect(chunk) {
      size += chunk.length;
      if (size > MAX_BODY) return tooLarge();
      chunks.push(chunk);
    }
    if (Number(req.headers["content-length"]) > MAX_BODY) return tooLarge();
    req.on("data", collect);
    req.on("error", () => reject(new MemoryError("VALIDATION", 400)));
    req.on("end", () => {
      if (size > MAX_BODY) return;
      try {
        resolve(
          JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
              Buffer.concat(chunks),
            ),
          ),
        );
      } catch {
        reject(new MemoryError("VALIDATION", 400));
      }
    });
  });
}

function requireAdmin(access) {
  if (access.role !== "admin") throw new MemoryError("FORBIDDEN", 403);
}

function companionSettings(value, previous) {
  if (!companionSettingsValid(value, { partial: true, allowUnknown: false }))
    throw new MemoryError("VALIDATION", 422);
  return normalizeCompanionSettings({ ...previous, ...value });
}

function sourceSession(store, access, sourceId, sessionId) {
  if (access.role !== "source" || access.sourceId !== sourceId)
    throw new MemoryError("FORBIDDEN", 403);
  const source = store.getSource(sourceId);
  if (
    !source?.enabled ||
    !selected(source.approvedSessions, sessionId) ||
    !access.sessionGrants.some(
      (grant) =>
        grant.sourceId === sourceId && selected(grant.sessions, sessionId),
    )
  )
    throw new MemoryError("FORBIDDEN", 403);
  return source;
}

function checkIngest(store, access, data) {
  if (
    !data ||
    !["conversations", "segments", "messages", "captureReports"].every((name) =>
      Array.isArray(data[name]),
    )
  )
    throw new MemoryError("VALIDATION", 422);
  if (data.messages.length > 100) throw new MemoryError("VALIDATION", 413);
  const origin = (value) => id(value.sourceId) && id(value.sessionId);
  const ref = (value) =>
    shape(value, [
      "sourceId",
      "sessionId",
      "segmentId",
      "messageId",
      "revision",
    ]) &&
    origin(value) &&
    [value.segmentId, value.messageId, value.revision].every(id);
  const valid = {
    conversations: (v) =>
      shape(
        v,
        [
          "sourceId",
          "sessionId",
          "title",
          "projectId",
          "scopeMapping",
          "cwd",
          "activeBranchId",
        ],
        ["agentIdentity"],
      ) &&
      origin(v) &&
      (v.agentIdentity === undefined || publicIdentity(v.agentIdentity)) &&
      text(v.title) &&
      text(v.cwd) &&
      nullableId(v.activeBranchId) &&
      nullableId(v.projectId) &&
      ["unmapped", "personal", "project"].includes(v.scopeMapping) &&
      (v.scopeMapping === "project" ? id(v.projectId) : v.projectId === null),
    segments: (v) =>
      shape(v, [
        "id",
        "sourceId",
        "sessionId",
        "kind",
        "captureEpochId",
        "archived",
        "startedAt",
      ]) &&
      origin(v) &&
      id(v.id) &&
      id(v.captureEpochId) &&
      ["live", "replay"].includes(v.kind) &&
      typeof v.archived === "boolean" &&
      timestamp(v.startedAt),
    messages: (v) =>
      shape(
        v,
        [
          "sourceId",
          "sessionId",
          "segmentId",
          "messageId",
          "revision",
          "role",
          "text",
          "sourceTime",
          "capturedAt",
          "identityKind",
          "parentMessageId",
          "branchId",
          "historyKind",
        ],
        ["ingestionMode", "completion", "turnComplete"],
      ) &&
      origin(v) &&
      [v.segmentId, v.messageId, v.revision].every(id) &&
      ["user", "assistant"].includes(v.role) &&
      text(v.text) &&
      (v.sourceTime === null || timestamp(v.sourceTime)) &&
      timestamp(v.capturedAt) &&
      ["provider", "capture"].includes(v.identityKind) &&
      nullableId(v.parentMessageId) &&
      nullableId(v.branchId) &&
      ["live", "replay"].includes(v.historyKind) &&
      (v.ingestionMode === undefined ||
        ["live", "initial_sync", "backfill", "unknown"].includes(
          v.ingestionMode,
        )) &&
      (v.completion === undefined ||
        ["complete", "incomplete", "unknown"].includes(v.completion)) &&
      (v.turnComplete === undefined || typeof v.turnComplete === "boolean"),
    captureReports: (v) =>
      shape(v, [
        "id",
        "sourceId",
        "sessionId",
        "segmentId",
        "captureEpochId",
        "status",
        "reason",
        "occurredAt",
        "lostRefs",
        "coverageRefs",
        "coveredReportIds",
      ]) &&
      origin(v) &&
      id(v.id) &&
      nullableId(v.segmentId) &&
      id(v.captureEpochId) &&
      ["gap", "uncertain", "complete"].includes(v.status) &&
      [
        "buffer_overflow",
        "relay_exit",
        "journal_overflow",
        "lease_expired",
        "verified_backfill",
      ].includes(v.reason) &&
      timestamp(v.occurredAt) &&
      Array.isArray(v.lostRefs) &&
      v.lostRefs.every(ref) &&
      Array.isArray(v.coverageRefs) &&
      v.coverageRefs.every(ref) &&
      Array.isArray(v.coveredReportIds) &&
      v.coveredReportIds.every(id),
  };
  for (const [name, check] of Object.entries(valid))
    if (!data[name].every(check)) throw new MemoryError("VALIDATION", 422);
  const conversations = new Map(
    data.conversations.map((value) => [value.sessionId, value]),
  );
  for (const collection of [
    data.conversations,
    data.segments,
    data.messages,
    data.captureReports,
  ]) {
    for (const value of collection) {
      const source = sourceSession(
        store,
        access,
        value.sourceId,
        value.sessionId,
      );
      for (const metadata of [
        conversations.get(value.sessionId),
        store.getConversation(value.sourceId, value.sessionId),
      ]) {
        if (
          metadata?.scopeMapping === "project" &&
          (!access.allowedProjects.includes(metadata.projectId) ||
            !source.allowedProjects.includes(metadata.projectId))
        )
          throw new MemoryError("FORBIDDEN", 403);
        if (
          metadata?.scopeMapping === "personal" &&
          !(access.allowPersonal && source.allowPersonal)
        )
          throw new MemoryError("FORBIDDEN", 403);
      }
    }
  }
}

function validSource(value) {
  const fields = [
    "id",
    "agentIdentity",
    "connectionId",
    "kind",
    "enabled",
    "approvedSessions",
    "allowedProjects",
    "allowPersonal",
    "approvedRoots",
    "scopeMappings",
    "eventTimeZone",
  ];
  const identityFields = ["id", "name", "version", "protocolVersion"];
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((name) => !fields.includes(name)) ||
    !value.agentIdentity ||
    Object.keys(value.agentIdentity).some(
      (name) => !identityFields.includes(name),
    )
  )
    throw new MemoryError("VALIDATION", 422);
  const identity = value.agentIdentity;
  const selection = value.approvedSessions;
  if (
    !(selection?.mode === "all"
      ? shape(selection, ["mode"])
      : shape(selection, ["mode", "sessionIds"]) &&
        selection.mode === "selected" &&
        Array.isArray(selection.sessionIds) &&
        selection.sessionIds.every(id))
  )
    throw new MemoryError("VALIDATION", 422);
  if (
    !(identity.version === null || typeof identity.version === "string") ||
    !(
      identity.protocolVersion === null ||
      (Number.isInteger(identity.protocolVersion) &&
        identity.protocolVersion > 0)
    ) ||
    typeof identity.name !== "string" ||
    [...identity.name].length > 128
  )
    throw new MemoryError("VALIDATION", 422);
  if (
    value.eventTimeZone !== undefined &&
    (value.kind !== "agent_server" || !validEventTimeZone(value.eventTimeZone))
  )
    throw new MemoryError("VALIDATION", 422);
  if (
    !value ||
    !id(value.id) ||
    !id(value.connectionId) ||
    !["agent_server", "acp_relay"].includes(value.kind) ||
    typeof value.enabled !== "boolean" ||
    !id(value.agentIdentity?.id) ||
    typeof value.agentIdentity.name !== "string" ||
    !Array.isArray(value.allowedProjects) ||
    !value.allowedProjects.every(id) ||
    typeof value.allowPersonal !== "boolean" ||
    !Array.isArray(value.approvedRoots) ||
    !value.approvedRoots.every((path) => typeof path === "string") ||
    !["all", "selected"].includes(value.approvedSessions?.mode)
  )
    throw new MemoryError("VALIDATION", 422);
  if (value.scopeMappings !== undefined) {
    if (!Array.isArray(value.scopeMappings))
      throw new MemoryError("VALIDATION", 422);
    const roots = new Set();
    for (const mapping of value.scopeMappings) {
      if (
        !shape(mapping, ["root", "scope"]) ||
        !value.approvedRoots.includes(mapping.root) ||
        roots.has(mapping.root)
      )
        throw new MemoryError("VALIDATION", 422);
      roots.add(mapping.root);
      const scope = mapping.scope;
      if (
        !(scope?.kind === "personal"
          ? shape(scope, ["kind"]) && value.allowPersonal
          : shape(scope, ["kind", "projectId"]) &&
            scope.kind === "project" &&
            value.allowedProjects.includes(scope.projectId))
      )
        throw new MemoryError("VALIDATION", 422);
    }
  }
  return value;
}

function sourceView(store, config, now, runtime) {
  const reports = store.getCaptureReports(config.id);
  const covered = new Set(
    reports
      .filter((entry) => entry.status === "complete")
      .flatMap((entry) => entry.coveredReportIds),
  );
  const outstanding = reports.filter(
    (entry) => entry.status !== "complete" && !covered.has(entry.id),
  );
  const leases = store.getCaptureLeases(config.id);
  let state = !config.enabled ? "paused" : "ready";
  if (config.enabled) {
    if (outstanding.some((entry) => entry.status === "gap"))
      state = "capture_gap";
    else if (
      outstanding.length ||
      !leases.length ||
      leases.some((lease) => lease.expiresAt <= now)
    )
      state = "completeness_unknown";
  }
  const last = leases.length
    ? Math.max(...leases.map((lease) => lease.lastHeartbeatAt))
    : null;
  const activeRuntime = config.enabled ? runtime : undefined;
  if (
    activeRuntime &&
    ["unsupported", "unavailable", "syncing"].includes(activeRuntime.state)
  )
    state = activeRuntime.state;
  return {
    config,
    status: {
      sourceId: config.id,
      state,
      lastSyncAt:
        activeRuntime?.lastSyncAt ??
        (last === null ? null : new Date(last).toISOString()),
      lastErrorCode: activeRuntime?.lastErrorCode ?? null,
      outstandingReportIds: outstanding.map((report) => report.id),
    },
  };
}

/** Local-only memory HTTP API; no Agent Server endpoints are implemented here. */
export async function startMemoryServer({
  store,
  auth,
  host = "127.0.0.1",
  port,
  allowedOrigins = [],
  now = Date.now,
  log = () => {},
  collectorStatuses = () => [],
}) {
  if (
    host !== "127.0.0.1" ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535
  )
    throw new MemoryError("VALIDATION");
  const rates = new Map();
  const viewSource = (config) =>
    sourceView(
      store,
      config,
      now(),
      collectorStatuses().find((status) => status.sourceId === config.id),
    );
  function rate(key, maximum) {
    const time = now();
    for (const [name, entry] of rates)
      if (entry.expiresAt <= time) rates.delete(name);
    const entry = rates.get(key) ?? { count: 0, expiresAt: time + 60000 };
    entry.count++;
    rates.set(key, entry);
    if (entry.count > maximum) throw new MemoryError("UNAVAILABLE", 429);
  }
  const server = createServer(async (req, res) => {
    try {
      let hostname;
      try {
        hostname = new URL(`http://${req.headers.host}`).hostname;
      } catch {
        throw new MemoryError("FORBIDDEN", 403);
      }
      if (
        !["127.0.0.1", "localhost", "[::1]"].includes(hostname) ||
        (req.headers.origin && !allowedOrigins.includes(req.headers.origin))
      )
        throw new MemoryError("FORBIDDEN", 403);
      if (req.headers.origin) {
        res.setHeader("access-control-allow-origin", req.headers.origin);
        res.setHeader("vary", "Origin");
      }
      if (req.method === "OPTIONS") {
        res.setHeader(
          "access-control-allow-headers",
          "authorization,content-type",
        );
        res.setHeader(
          "access-control-allow-methods",
          "GET,POST,PATCH,DELETE,OPTIONS",
        );
        return json(res, 204);
      }
      const path = new URL(req.url, "http://127.0.0.1").pathname;
      if (!path.startsWith(`${PREFIX}/`))
        throw new MemoryError("VALIDATION", 404);
      const route = path.slice(PREFIX.length);
      if (req.method === "GET" && route === "/healthz")
        return json(res, 200, {
          version: "0.1.0",
          protocolVersion: 1,
          status: "ready",
          capabilities: ["history-search", "source-session-scopes"],
        });
      if (req.method === "POST" && route === "/pair") {
        rate(`pair:${req.socket.remoteAddress}`, 5);
        const data = await body(req);
        return json(res, 200, auth.pair(data?.code));
      }
      const header = req.headers.authorization;
      const access = auth.authenticate(
        typeof header === "string" && header.startsWith("Bearer ")
          ? header.slice(7)
          : "",
      );
      rate(access.tokenId, 60);
      if (req.method === "POST" && route === "/conversations/search")
        return json(
          res,
          200,
          searchConversations(store, await body(req), access),
        );
      if (req.method === "POST" && route === "/conversations/excerpt")
        return json(res, 200, getExcerpt(store, await body(req), access));
      if (req.method === "POST" && route === "/companion/context")
        return json(
          res,
          200,
          getMichoContext(store, await body(req), access, now()),
        );
      if (req.method === "POST" && route === "/companion/events/search")
        return json(
          res,
          200,
          searchCompanionEvents(store, await body(req), access),
        );
      if (req.method === "POST" && route === "/companion/responses/search") {
        requireAdmin(access);
        const input = await body(req);
        if (!id(input?.sourceId) || !id(input?.sessionId))
          throw new MemoryError("VALIDATION");
        authorizeConversation(store, access, input.sourceId, input.sessionId);
        const settings = normalizeCompanionSettings(
          store.getCompanionSettings(),
        );
        const source = store.getSource(input.sourceId);
        const conversation = store.getConversation(
          input.sourceId,
          input.sessionId,
        );
        const permitted =
          source?.enabled &&
          selected(source.approvedSessions, input.sessionId) &&
          (conversation?.scopeMapping === "project"
            ? source.allowedProjects.includes(conversation.projectId)
            : conversation?.scopeMapping === "personal"
              ? source.allowPersonal
              : true);
        return json(
          res,
          200,
          settings.analysisEnabled &&
            settings.inlineCompanionEnabled &&
            permitted
            ? store.listCompanionResponses({
                sourceId: input.sourceId,
                sessionId: input.sessionId,
              })
            : [],
        );
      }
      if (req.method === "POST" && route === "/companion/responses/feedback") {
        requireAdmin(access);
        const input = await body(req);
        if (!id(input?.id)) throw new MemoryError("VALIDATION");
        return json(
          res,
          200,
          store.provideCompanionFeedback(input.id, input.feedback),
        );
      }
      if (req.method === "GET" && route === "/conversations/filters") {
        requireAdmin(access);
        return json(res, 200, store.listConversationFilters(access));
      }
      if (route === "/companion/settings") {
        requireAdmin(access);
        if (req.method === "GET")
          return json(
            res,
            200,
            normalizeCompanionSettings(
              store.getCompanionSettings() ?? DEFAULT_COMPANION_SETTINGS,
            ),
          );
        if (req.method === "PUT")
          return json(
            res,
            200,
            store.setCompanionSettings(
              companionSettings(await body(req), store.getCompanionSettings()),
            ),
          );
      }
      if (route === "/companion/personality" && req.method === "GET") {
        requireAdmin(access);
        const settings = normalizeCompanionSettings(
          store.getCompanionSettings(),
        );
        const timeline = store
          .listMichoTimeline({ limit: 30 })
          .filter((event) => {
            if (event.status === "retracted") return true;
            try {
              authorizeConversation(
                store,
                access,
                event.userRef.sourceId,
                event.userRef.sessionId,
              );
            } catch (error) {
              if (error instanceof MemoryError) return false;
              throw error;
            }
            return true;
          })
          .map((event) => ({
            ...event,
            response:
              event.kind === "care" &&
              (!settings.analysisEnabled || !settings.proactiveContactEnabled)
                ? null
                : event.response,
          }));
        return json(res, 200, {
          binding: store.getMichoSession(),
          state: store.getMichoPersonality(),
          timeline,
        });
      }
      if (
        route === "/companion/personality/closeness" &&
        req.method === "PUT"
      ) {
        requireAdmin(access);
        return json(res, 200, store.setMichoCloseness(await body(req)));
      }
      if (
        route === "/companion/personality/feedback" &&
        req.method === "POST"
      ) {
        requireAdmin(access);
        const input = await body(req);
        if (!id(input?.id)) throw new MemoryError("VALIDATION");
        return json(
          res,
          200,
          store.provideMichoFeedback(input.id, input.feedback),
        );
      }
      if (route === "/companion/session") {
        requireAdmin(access);
        if (req.method === "GET")
          return json(res, 200, store.getMichoSession());
        if (req.method === "PUT")
          return json(res, 200, store.setMichoSession(await body(req)));
        if (req.method === "DELETE") {
          const input = await body(req);
          store.clearMichoSession(input?.conversationId, input?.backendId);
          return json(res, 204);
        }
      }
      if (route === "/companion/session/migrate" && req.method === "POST") {
        requireAdmin(access);
        return json(res, 200, store.migrateMichoSession(await body(req)));
      }
      if (route === "/companion/observations" && req.method === "GET") {
        requireAdmin(access);
        const status =
          new URL(req.url, "http://127.0.0.1").searchParams.get("status") ??
          undefined;
        return json(res, 200, store.listEmotionObservations({ status }));
      }
      if (route === "/companion/intents" && req.method === "GET") {
        requireAdmin(access);
        const status =
          new URL(req.url, "http://127.0.0.1").searchParams.get("status") ??
          undefined;
        return json(res, 200, store.listCareIntents({ status }));
      }
      if (
        route.startsWith("/companion/intents/") &&
        route.endsWith("/feedback") &&
        req.method === "POST"
      ) {
        requireAdmin(access);
        const parts = route
          .slice("/companion/intents/".length, -"/feedback".length)
          .split("/");
        if (parts.length !== 1 || !id(decodeURIComponent(parts[0])))
          throw new MemoryError("VALIDATION", 422);
        const data = await body(req);
        if (
          !data ||
          typeof data.feedback !== "string" ||
          (data.expectedStatus !== undefined &&
            typeof data.expectedStatus !== "string")
        )
          throw new MemoryError("VALIDATION", 422);
        return json(
          res,
          200,
          store.provideCareFeedback({
            intentId: decodeURIComponent(parts[0]),
            feedback: data.feedback,
            expectedStatus: data.expectedStatus,
          }),
        );
      }
      if (req.method === "POST" && route === "/ingest") {
        const data = await body(req);
        checkIngest(store, access, data);
        return json(res, 200, store.ingest(access.sourceId, data));
      }
      if (req.method === "POST" && route === "/capture/leases") {
        const data = await body(req);
        sourceSession(store, access, data?.sourceId, data?.sessionId);
        const timestamp = now();
        return json(
          res,
          200,
          store.registerCaptureLease({
            sourceId: data.sourceId,
            sessionId: data.sessionId,
            captureEpochId: data.captureEpochId,
            lastHeartbeatAt: timestamp,
            expiresAt: timestamp + 15000,
          }),
        );
      }
      requireAdmin(access);
      if (req.method === "GET" && route === "/sources")
        return json(res, 200, store.listSources().map(viewSource));
      if (req.method === "POST" && route === "/sources")
        return json(
          res,
          200,
          viewSource(store.setSource(validSource(await body(req)))),
        );
      if (req.method === "PATCH" && route.startsWith("/sources/")) {
        const sourceId = decodeURIComponent(route.slice("/sources/".length));
        const existing = store.getSource(sourceId);
        const changes = await body(req);
        if (!existing || changes?.id || changes?.connectionId)
          throw new MemoryError("VALIDATION", 422);
        return json(
          res,
          200,
          viewSource(store.setSource(validSource({ ...existing, ...changes }))),
        );
      }
      if (req.method === "POST" && route === "/tokens") {
        const data = await body(req);
        if (
          !Array.isArray(data?.sessionGrants) ||
          data.sessionGrants.some((grant) => !grant || !id(grant.sourceId))
        )
          throw new MemoryError("VALIDATION", 422);
        if (
          data.sessionGrants.some((grant) => !store.getSource(grant.sourceId))
        )
          throw new MemoryError("FORBIDDEN", 403);
        return json(res, 200, auth.issueToken(access, data));
      }
      if (req.method === "DELETE" && route.startsWith("/tokens/")) {
        auth.revoke(access, decodeURIComponent(route.slice("/tokens/".length)));
        return json(res, 204);
      }
      if (req.method === "DELETE" && route.startsWith("/conversations/")) {
        const parts = route.slice("/conversations/".length).split("/");
        if (parts.length !== 2) throw new MemoryError("VALIDATION", 422);
        store.forgetConversation(...parts.map(decodeURIComponent));
        return json(res, 204);
      }
      throw new MemoryError("VALIDATION", 404);
    } catch (error) {
      const failure =
        error instanceof MemoryError ? error : new MemoryError("UNAVAILABLE");
      const defaults = {
        UNAUTHORIZED: 401,
        FORBIDDEN: 403,
        VALIDATION: 422,
        CONFLICT: 409,
        UNSUPPORTED_SOURCE: 426,
        UNAVAILABLE: 503,
      };
      log(`memory-request:${failure.code}`);
      if (!res.headersSent)
        json(res, failure.status ?? defaults[failure.code], {
          error: { code: failure.code, message: failure.message },
        });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.listen(port, host);
  await once(server, "listening");
  let closed = false;
  return {
    url: `http://${host}:${server.address().port}`,
    close: async () => {
      if (closed) return;
      closed = true;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
