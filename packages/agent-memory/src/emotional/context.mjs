import { MemoryError } from "../client.mjs";
import { authorizeConversation } from "../search.mjs";
import { normalizeCompanionSettings } from "./settings.mjs";
import { buildTemporalContext } from "./temporal-context.mjs";

const clip = (text, max = 1000) => [...text].slice(0, max).join("");

function authorizedActions(store, input, access) {
  return store.listMichoTimeline(input).filter((event) => {
    if (event.kind !== "care" || event.status === "retracted") return false;
    try {
      authorizeConversation(
        store,
        access,
        event.userRef.sourceId,
        event.userRef.sessionId,
      );
      return (
        !!store.getMessage(event.userRef) &&
        (!event.answerRef || !!store.getMessage(event.answerRef))
      );
    } catch (error) {
      if (error instanceof MemoryError) return false;
      throw error;
    }
  });
}

/** Confirmed memory and proactive history, never a second transcript. */
export function getMichoContext(store, input, access, now = Date.now()) {
  const origin = authorizeConversation(
    store,
    access,
    input?.sourceId,
    input?.sessionId,
  );
  const settings = normalizeCompanionSettings(store.getCompanionSettings());
  const query = input.query ?? "",
    limit = input.limit ?? 5;
  if (
    typeof query !== "string" ||
    query.length > 1000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 10
  )
    throw new MemoryError("VALIDATION");
  const memories = [];
  const scopes =
    origin.scopeMapping === "project"
      ? [{ kind: "project", projectId: origin.projectId }]
      : [];
  if (access.role === "admin" || access.allowPersonal)
    scopes.push({ kind: "personal" });
  for (const scope of scopes) {
    try {
      memories.push(
        ...store
          .searchMemory(scope, query, access)
          .slice(0, limit)
          .map((value) => ({
            id: value.id,
            text: clip(value.text),
            category: value.category,
            sourceRefs: value.sourceRefs,
            updatedAt: value.updatedAt,
          })),
      );
    } catch (error) {
      if (!(error instanceof MemoryError && error.code === "FORBIDDEN"))
        throw error;
    }
  }
  const events = authorizedActions(
    store,
    {
      sourceId: input.sourceId,
      limit: 100,
      from: new Date(now - 30 * 86400000).toISOString(),
    },
    access,
  );
  const relevant = events.filter(
    (event) =>
      !query ||
      (event.response ?? "").toLowerCase().includes(query.toLowerCase()),
  );
  const context = {
    temporal: buildTemporalContext(now, {
      ...settings,
      importantDates:
        access.role === "admin" || access.allowPersonal
          ? settings.importantDates
          : [],
    }),
    memories: memories.slice(0, limit),
    companionHistory: relevant.slice(0, limit).map((event) => ({
      id: event.id,
      userRef: event.userRef,
      answerRef: event.answerRef,
      content: clip(event.response ?? ""),
      feedback: event.feedback ?? null,
      createdAt: event.createdAt,
    })),
    // Preserve the read shape without exporting private model classifications.
    emotionTrend: [],
    truncated: false,
    relationship: {
      lastDirectInteractionAt: null,
      preferences: memories
        .filter((memory) => memory.category === "preference")
        .slice(0, 3)
        .map((memory) => ({ id: memory.id, text: clip(memory.text, 300) })),
      feedback: Object.fromEntries(
        ["helpful", "not_now", "incorrect", "dismissed"].map((feedback) => [
          feedback,
          events.filter((event) => event.feedback === feedback).length,
        ]),
      ),
      inferredCloseness: null,
    },
  };
  const binding = store.getMichoOwner();
  if (binding) {
    try {
      if (binding.conversationId)
        authorizeConversation(
          store,
          access,
          input.sourceId,
          binding.conversationId,
        );
      const recent = store
        .findMessages({
          sourceId: input.sourceId,
          ...(binding.conversationId
            ? { sessionId: binding.conversationId }
            : { agentIdentityId: binding.profileId }),
          limit: 20,
        })
        .find((message) => {
          if (message.role !== "user") return false;
          try {
            authorizeConversation(
              store,
              access,
              message.sourceId,
              message.sessionId,
            );
            return true;
          } catch (error) {
            if (error instanceof MemoryError) return false;
            throw error;
          }
        });
      context.relationship.lastDirectInteractionAt =
        recent?.sourceTime ?? recent?.capturedAt ?? null;
      if (access.role === "admin" || access.allowPersonal) {
        const state = store.getMichoPersonality();
        Object.assign(context.relationship, {
          closeness: state.closeness,
          dimensions: state.dimensions,
          nextEligibleAt: state.nextEligibleAt,
          contactPaused: state.contactPaused,
          closenessAnchors: settings.closenessAnchors.map((anchor) => ({
            ...anchor,
            description: clip(anchor.description, 300),
          })),
        });
      }
    } catch (error) {
      if (!(error instanceof MemoryError)) throw error;
    }
  }
  while (JSON.stringify(context).length > 5500) {
    context.truncated = true;
    if (context.companionHistory.length) context.companionHistory.pop();
    else if (context.memories.length) context.memories.pop();
    else if (context.emotionTrend.length) context.emotionTrend.pop();
    else if (context.temporal.importantDates.length)
      context.temporal.importantDates.pop();
    else throw new MemoryError("VALIDATION");
  }
  return context;
}

export function searchCompanionEvents(store, input, access) {
  authorizeConversation(store, access, input?.sourceId, input?.sessionId);
  const limit = input.limit ?? 5;
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 10 ||
    (input.query !== undefined &&
      (typeof input.query !== "string" || input.query.length > 1000))
  )
    throw new MemoryError("VALIDATION");
  const events = authorizedActions(
    store,
    {
      sourceId: input.sourceId,
      sessionId: input.sessionId,
      limit: 100,
      query: input.query,
      from: input.from,
      to: input.to,
    },
    access,
  );
  const items = [];
  for (const event of events) {
    const item = {
      id: event.id,
      userRef: event.userRef,
      answerRef: event.answerRef,
      content: clip(event.response ?? ""),
      reason: event.reason,
      feedback: event.feedback ?? null,
      createdAt: event.createdAt,
    };
    if (items.length >= limit || JSON.stringify([...items, item]).length > 5000)
      break;
    items.push(item);
  }
  return { items, truncated: items.length < events.length };
}
