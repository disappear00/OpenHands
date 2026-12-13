import { randomUUID } from "node:crypto";
import { MemoryError } from "../client.mjs";
import { authorizeConversation } from "../search.mjs";
import { normalizeCompanionSettings } from "./settings.mjs";
import { inQuietHours } from "./companion.mjs";
import { buildTemporalContext, localDay } from "./temporal-context.mjs";

const refOf = (message) =>
  Object.fromEntries(
    ["sourceId", "sessionId", "segmentId", "messageId", "revision"].map(
      (key) => [key, message[key]],
    ),
  );
const clip = (text, max = 1000) => [...text].slice(0, max).join("");

function authorizedEvents(store, input, access) {
  return store.listCompanionEvents(input).filter((event) => {
    try {
      authorizeConversation(
        store,
        access,
        event.answerRef.sourceId,
        event.answerRef.sessionId,
      );
    } catch (error) {
      if (error instanceof MemoryError) return false;
      throw error;
    }
    return (
      event.status !== "retracted" &&
      store.getMessage(event.userRef) &&
      store.getMessage(event.answerRef)
    );
  });
}

/** Reader grants are checked on every projection read, not just at ingestion. */
export function getMichoContext(store, input, access, now = Date.now()) {
  const origin = authorizeConversation(
    store,
    access,
    input?.sourceId,
    input?.sessionId,
  );
  const settings = normalizeCompanionSettings(store.getCompanionSettings());
  const query = input.query ?? "";
  const limit = input.limit ?? 5;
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
  const events = authorizedEvents(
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
      `${event.response ?? ""} ${event.analysis?.evidence?.join(" ") ?? ""}`
        .toLowerCase()
        .includes(query.toLowerCase()),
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
      answerRef: event.answerRef,
      content: clip(event.response ?? ""),
      feedback: event.feedback ?? null,
      createdAt: event.createdAt,
    })),
    emotionTrend: events.slice(0, 20).map((event) => ({
      signal: event.analysis?.signal,
      intensity: event.analysis?.intensity,
      createdAt: event.createdAt,
      weight: Number(
        Math.exp(-(now - Date.parse(event.createdAt)) / (7 * 86400000)).toFixed(
          3,
        ),
      ),
    })),
    truncated: false,
  };
  const binding = store.getMichoSession();
  let lastDirectInteractionAt = null;
  let bindingAuthorized = false;
  if (binding) {
    try {
      authorizeConversation(
        store,
        access,
        input.sourceId,
        binding.conversationId,
      );
      bindingAuthorized = true;
      const recent = store
        .findMessages({
          sourceId: input.sourceId,
          sessionId: binding.conversationId,
          limit: 20,
        })
        .find((message) => message.role === "user");
      lastDirectInteractionAt =
        recent?.sourceTime ?? recent?.capturedAt ?? null;
    } catch (error) {
      if (!(error instanceof MemoryError)) throw error;
    }
  }
  context.relationship = {
    lastDirectInteractionAt,
    preferences: context.memories
      .filter((memory) => memory.category === "preference")
      .map((memory) => ({ id: memory.id, text: clip(memory.text, 300) }))
      .slice(0, 3),
    feedback: Object.fromEntries(
      ["helpful", "not_now", "incorrect", "dismissed"].map((feedback) => [
        feedback,
        events.filter((event) => event.feedback === feedback).length,
      ]),
    ),
    inferredCloseness: null,
  };
  if (bindingAuthorized && (access.role === "admin" || access.allowPersonal)) {
    const personality = store.getMichoPersonality();
    context.relationship.closeness = personality.closeness;
    context.relationship.dimensions = personality.dimensions;
    context.relationship.nextEligibleAt = personality.nextEligibleAt;
    context.relationship.contactPaused = personality.contactPaused;
    context.relationship.closenessAnchors = settings.closenessAnchors.map(
      (anchor) => ({ ...anchor, description: clip(anchor.description, 300) }),
    );
    if (
      settings.closenessAnchors.some(
        (anchor) => [...anchor.description].length > 300,
      )
    )
      context.truncated = true;
  }
  // A bounded overview; exact original text remains available via memory_get_excerpt.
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
  const events = authorizedEvents(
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
  for (const event of events.filter(
    (event) =>
      !input.query ||
      (event.response ?? "").toLowerCase().includes(input.query.toLowerCase()),
  )) {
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

function contactLimitReason(past, settings, current) {
  if (
    past.some(
      (event) =>
        event.feedback === "not_now" &&
        current - Date.parse(event.feedbackAt) < 86400000,
    )
  )
    return "not_now";
  const generated = past.filter(
    (event) => event.response && event.status !== "retracted",
  );
  if (
    generated.some(
      (event) => current - Date.parse(event.createdAt) < settings.cooldownMs,
    )
  )
    return "cooldown";
  if (
    generated.filter(
      (event) =>
        localDay(Date.parse(event.createdAt), settings.timeZone) ===
        localDay(current, settings.timeZone),
    ).length >= settings.dailyLimit
  )
    return "daily_limit";
  return null;
}

/** One worker serializes isolated model jobs; none are sent to the bound direct chat. */
export function createInlineCompanionWorker({
  store,
  analyze,
  accessProvider,
  now = () => Date.now(),
}) {
  const inFlight = new Map();
  let queue = Promise.resolve();
  async function process(message) {
    const settings = normalizeCompanionSettings(store.getCompanionSettings());
    const binding = store.getMichoSession();
    const ignored = (reason) => ({ status: "ignored", reason });
    if (!settings.analysisEnabled || !settings.inlineCompanionEnabled)
      return ignored("disabled");
    if (
      !message ||
      message.role !== "assistant" ||
      message.turnComplete !== true ||
      message.ingestionMode !== "live" ||
      message.completion !== "complete"
    )
      return ignored("not_live_turn");
    if (!binding || message.sessionId === binding.conversationId)
      return ignored("micho_conversation");
    if (
      settings.michoSourceIds.includes(message.sourceId) ||
      store.getConversation(message.sourceId, message.sessionId)?.agentIdentity
        ?.id === binding.profileId
    )
      return ignored("micho_source");
    const access = accessProvider();
    try {
      authorizeConversation(store, access, message.sourceId, message.sessionId);
    } catch (error) {
      if (error instanceof MemoryError) return ignored("unauthorized");
      throw error;
    }
    const answerRef = refOf(message);
    const existing = store.getCompanionEvent(answerRef);
    if (existing)
      return {
        status: existing.status,
        reason: "duplicate",
        response: existing,
      };
    const rows = store.findMessages({
      sourceId: message.sourceId,
      sessionId: message.sessionId,
      segmentId: message.segmentId,
      limit: 100,
    });
    const answer = rows.find(
      (row) =>
        row.messageId === message.messageId &&
        row.revision === message.revision,
    );
    const users = rows.filter(
      (row) => row.role === "user" && row.rowId < answer?.rowId,
    );
    const user =
      users.find((row) => row.messageId === message.parentMessageId) ??
      users[0];
    if (
      !user ||
      user.ingestionMode !== "live" ||
      user.completion !== "complete"
    )
      return ignored("user_unavailable");
    const current = now();
    if (
      current - Date.parse(user.sourceTime ?? user.capturedAt) >
      settings.observationTtlMs
    )
      return ignored("expired");
    if (!settings.proactiveContactEnabled) return ignored("contact_disabled");
    if (inQuietHours(current, settings.quietHours, settings.timeZone))
      return ignored("quiet_hours");
    const past = authorizedEvents(
      store,
      {
        sourceId: message.sourceId,
        limit: 100,
        from: new Date(current - 30 * 86400000).toISOString(),
      },
      access,
    );
    const limitReason = contactLimitReason(past, settings, current);
    if (limitReason) return ignored(limitReason);
    if (!settings.modelAnalysisEnabled || typeof analyze !== "function")
      return ignored("model_disabled");
    const context = getMichoContext(
      store,
      {
        sourceId: message.sourceId,
        sessionId: message.sessionId,
        query: "",
        limit: 5,
      },
      access,
      current,
    );
    // Dates entered into Micho's settings are explicit consent for its model
    // analysis. General reader MCPs do not acquire personal-date permission.
    context.temporal = buildTemporalContext(current, settings);
    context.temporal.importantDates = context.temporal.importantDates.slice(
      0,
      5,
    );
    const analysis = await analyze({
      user: { ...user, text: clip(user.text, 3000) },
      answer: { ...message, text: clip(message.text, 3000) },
      context,
      binding,
    });
    // Re-check after model execution: consent, binding and source evidence may change in flight.
    const latest = normalizeCompanionSettings(store.getCompanionSettings());
    try {
      authorizeConversation(
        store,
        accessProvider(),
        message.sourceId,
        message.sessionId,
      );
    } catch (error) {
      if (error instanceof MemoryError) return ignored("unauthorized");
      throw error;
    }
    if (
      JSON.stringify(settings) !== JSON.stringify(latest) ||
      !latest.analysisEnabled ||
      !latest.proactiveContactEnabled ||
      !latest.inlineCompanionEnabled ||
      !latest.modelAnalysisEnabled ||
      JSON.stringify(binding) !== JSON.stringify(store.getMichoSession())
    )
      return ignored("settings_changed");
    if (!store.getMessage(answerRef) || !store.getMessage(refOf(user)))
      return ignored("evidence_changed");
    if (
      now() - Date.parse(user.sourceTime ?? user.capturedAt) >
      latest.observationTtlMs
    )
      return ignored("expired");
    const latestLimit = contactLimitReason(
      authorizedEvents(
        store,
        { sourceId: message.sourceId, limit: 100 },
        accessProvider(),
      ),
      latest,
      now(),
    );
    if (latestLimit) return ignored(latestLimit);
    let reason = "companion_opportunity";
    const contextualReminder =
      analysis?.opportunityType === "contextual_reminder";
    const knownMemoryIds = new Set(
      [
        ...getMichoContext(
          store,
          { sourceId: message.sourceId, sessionId: message.sessionId },
          accessProvider(),
          now(),
        ).memories,
        ...buildTemporalContext(now(), latest).importantDates,
      ].map((item) => item.id),
    );
    if (
      !analysis ||
      (!contextualReminder &&
        (analysis.signal === "none" || analysis.suggestedAction === "none"))
    )
      reason = "no_opportunity";
    else if (
      contextualReminder &&
      (!analysis.memoryIds?.length ||
        !analysis.memoryIds.every((id) => knownMemoryIds.has(id)))
    )
      reason = "unconfirmed_reminder";
    else if (analysis.target !== "self") reason = "not_about_user";
    else if (!["medium", "high"].includes(analysis.confidence))
      reason = "low_confidence";
    else if (analysis.mainAnswerAddressed) reason = "already_addressed";
    else if (typeof analysis.response !== "string" || !analysis.response.trim())
      reason = "empty_response";
    else if (inQuietHours(now(), latest.quietHours, latest.timeZone))
      reason = "quiet_hours";
    const event = store.saveCompanionEvent({
      id: randomUUID(),
      userRef: refOf(user),
      answerRef,
      sourceAgentMessageId: message.messageId,
      backendId: binding.backendId,
      michoProfileId: binding.profileId,
      analysis,
      status: reason === "companion_opportunity" ? "generated" : "suppressed",
      reason,
      response:
        reason === "companion_opportunity"
          ? clip(analysis.response, 2000)
          : null,
      createdAt: new Date(now()).toISOString(),
      policyVersion: "inline-v1",
    });
    return { status: event.status, reason, response: event };
  }
  function processTurn(message) {
    const key = message ? JSON.stringify(refOf(message)) : "missing";
    if (!inFlight.has(key)) {
      queue = queue.catch(() => {}).then(() => process(message));
      inFlight.set(
        key,
        queue.finally(() => inFlight.delete(key)),
      );
    }
    return inFlight.get(key);
  }
  return Object.freeze({ processTurn });
}
