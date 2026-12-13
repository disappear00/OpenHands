import { randomUUID } from "node:crypto";
import { MemoryError } from "../client.mjs";
import { authorizeConversation } from "../search.mjs";
import { normalizeCompanionSettings } from "./settings.mjs";
import { getMichoContext } from "./inline-companion.mjs";
import { matchMichoSuddenChange } from "./personality-prompt.mjs";
import {
  MICHO_RELATIONSHIP_DIMENSIONS,
  michoBindingKey,
  parseMichoCooldownRequest,
} from "./personality-state.mjs";
import { buildTemporalContext } from "./temporal-context.mjs";

const refOf = (message) =>
  Object.fromEntries(
    ["sourceId", "sessionId", "segmentId", "messageId", "revision"].map(
      (key) => [key, message[key]],
    ),
  );
const clip = (value, size = 3000) => [...value].slice(0, size).join("");
const ignored = (reason) => ({ status: "ignored", reason });
const cooldownKey = (user) => JSON.stringify(["user_cooldown", refOf(user)]);

/** One serialized event/due worker. Keywords only open an early model review. */
export function createMichoPersonalityWorker({
  store,
  analyze,
  accessProvider,
  now = () => Date.now(),
  onFailure = () => {},
}) {
  let queue = Promise.resolve();
  const pending = new Map();
  const serialize = (key, operation) => {
    if (!pending.has(key)) {
      queue = queue.catch(() => {}).then(operation);
      pending.set(
        key,
        queue.finally(() => pending.delete(key)),
      );
    }
    return pending.get(key);
  };

  function authorize(user, answer) {
    for (const message of [user, answer].filter(Boolean)) {
      authorizeConversation(
        store,
        accessProvider(),
        message.sourceId,
        message.sessionId,
      );
      if (!store.getMessage(refOf(message))) throw new MemoryError("CONFLICT");
    }
  }

  function pendingEvidence(plan) {
    const user = store.getMessage(plan.userRef);
    const answer = plan.answerRef ? store.getMessage(plan.answerRef) : null;
    try {
      if (!user || !answer || !store.michoMessageIsNew(plan.userRef))
        throw new MemoryError("CONFLICT");
      authorize(user, answer);
      return { user, answer };
    } catch (error) {
      if (!(error instanceof MemoryError)) throw error;
      store.cancelMichoAction(plan.id);
      return null;
    }
  }

  async function evaluate({
    user,
    answer,
    task,
    eventKey,
    trigger = [],
    plan,
  }) {
    const settings = normalizeCompanionSettings(store.getCompanionSettings());
    const binding = store.getMichoSession();
    if (!settings.analysisEnabled || !binding || typeof analyze !== "function")
      return ignored("disabled");
    const previous = store.getMichoDecision(eventKey);
    if (previous)
      return {
        status: previous.status,
        reason: "duplicate",
        timeline: previous,
      };
    try {
      authorize(user, answer);
    } catch (error) {
      if (error instanceof MemoryError) return ignored("unauthorized");
      throw error;
    }
    const state = settings.proactiveContactEnabled
      ? store.refreshMichoCooldown(now())
      : store.getMichoPersonality();
    if (!store.michoMessageIsNew(refOf(user)))
      return ignored("analysis_started_later");
    const direct = task === "relationship_update";
    const cooling =
      !direct &&
      state.nextEligibleAt &&
      Date.parse(state.nextEligibleAt) > now();
    if (cooling && !trigger.length && !plan) return ignored("cooldown");
    const context = getMichoContext(
      store,
      { sourceId: user.sourceId, sessionId: user.sessionId, limit: 5 },
      accessProvider(),
      now(),
    );
    context.temporal = buildTemporalContext(now(), settings);
    context.personality = state;
    context.closenessAnchors = settings.closenessAnchors;
    // The overview may contain shortened anchors; the grading task gets one full copy.
    delete context.relationship.closenessAnchors;
    context.timeline = store
      .listMichoTimeline({ limit: 10 })
      .filter((event) => {
        if (event.status === "retracted") return false;
        try {
          authorizeConversation(
            store,
            accessProvider(),
            event.userRef.sourceId,
            event.userRef.sessionId,
          );
          return true;
        } catch (error) {
          if (error instanceof MemoryError) return false;
          throw error;
        }
      })
      .map((event) => ({
        id: event.id,
        kind: event.kind,
        status: event.status,
        at: event.createdAt,
        reason: clip(event.reason, 300),
        feedback: event.feedback ?? null,
      }));
    context.permissions = {
      analysisEnabled: settings.analysisEnabled,
      proactiveCareEnabled: settings.proactiveContactEnabled,
      supplementEnabled: settings.inlineCompanionEnabled,
    };
    context.recentExchange = store
      .findMessages({
        sourceId: user.sourceId,
        sessionId: user.sessionId,
        limit: 6,
      })
      .reverse()
      .map((message) => ({
        role: message.role,
        text: clip(message.text, 500),
      }));
    while (JSON.stringify(context).length > 8000) {
      if (context.timeline.length) context.timeline.pop();
      else if (context.recentExchange.length) context.recentExchange.pop();
      else if (context.companionHistory.length) context.companionHistory.pop();
      else if (context.memories.length) context.memories.pop();
      else throw new MemoryError("VALIDATION");
      context.truncated = true;
    }
    let analysis = await analyze({
      user: { ...user, text: clip(user.text) },
      answer: answer ? { ...answer, text: clip(answer.text) } : null,
      context,
      binding,
      task,
      trigger,
      plan,
    });
    if (analysis?.cooldownMinutes != null) {
      if (
        !Number.isFinite(analysis.cooldownMinutes) ||
        analysis.cooldownMinutes <= 0 ||
        analysis.cooldownMinutes > 30
      )
        throw new MemoryError("VALIDATION");
      analysis = {
        ...analysis,
        nextEligibleAt: new Date(
          now() + analysis.cooldownMinutes * 60000,
        ).toISOString(),
      };
    }
    const latest = normalizeCompanionSettings(store.getCompanionSettings());
    if (
      JSON.stringify(settings) !== JSON.stringify(latest) ||
      JSON.stringify(binding) !== JSON.stringify(store.getMichoSession()) ||
      state.revision !== store.getMichoPersonality().revision
    )
      return ignored("settings_changed");
    try {
      authorize(user, answer);
    } catch (error) {
      if (error instanceof MemoryError) return ignored("evidence_changed");
      throw error;
    }
    if (
      !analysis ||
      !["none", "supplement", "care"].includes(analysis.action) ||
      typeof analysis.response !== "string" ||
      analysis.response.length > 2000 ||
      !["unchanged", "welcome", "space"].includes(analysis.contactPreference) ||
      (analysis.scheduleCare !== undefined &&
        typeof analysis.scheduleCare !== "boolean") ||
      typeof analysis.bypassCooldown !== "boolean" ||
      typeof analysis.newSituation !== "boolean" ||
      (analysis.nextEligibleAt != null &&
        (typeof analysis.nextEligibleAt !== "string" ||
          !/(Z|[+-]\d\d:\d\d)$/.test(analysis.nextEligibleAt) ||
          !Number.isFinite(Date.parse(analysis.nextEligibleAt)) ||
          Date.parse(analysis.nextEligibleAt) <= now() ||
          Date.parse(analysis.nextEligibleAt) > now() + 30 * 86400000))
    ) {
      onFailure({
        stage: "decision_validation",
        code: "VALIDATION",
        fields: ["decision_schema_or_timestamp"],
      });
      throw new MemoryError("VALIDATION");
    }
    const evidenceValid =
      Array.isArray(analysis.evidence) &&
      analysis.evidence.length > 0 &&
      analysis.evidence.every(
        (item) => typeof item === "string" && user.text.includes(item),
      );
    const confident = ["medium", "high"].includes(analysis.confidence);
    const contactPreference =
      confident && evidenceValid && (direct || analysis.target === "self")
        ? analysis.contactPreference
        : "unchanged";
    const scheduled = task === "proactive_action";
    // Expiry is a promised independent care action, not an optional opportunity.
    // Invalid/model-failed output retries; it never becomes a fabricated card.
    if (
      scheduled &&
      (analysis.action !== "care" ||
        !evidenceValid ||
        !analysis.response.trim())
    ) {
      onFailure({
        stage: "action_validation",
        code: "VALIDATION",
        fields: [
          ...(analysis.action !== "care" ? ["action"] : []),
          ...(!evidenceValid ? ["evidence"] : []),
          ...(!analysis.response.trim() ? ["response"] : []),
        ],
        ...(!evidenceValid
          ? {
              types: [
                !analysis.evidence?.length
                  ? "empty_evidence"
                  : analysis.evidence.every(
                        (item) =>
                          typeof item === "string" &&
                          answer?.text.includes(item),
                      )
                    ? "main_answer_evidence"
                    : "nonliteral_current_user_evidence",
              ],
            }
          : {}),
      });
      throw new MemoryError("VALIDATION");
    }
    const knownIds = new Set(context.memories.map((memory) => memory.id));
    let reason = "companion_opportunity";
    if (direct) reason = "relationship_evaluated";
    else if (scheduled) reason = "companion_opportunity";
    else if (analysis.action === "none") reason = "no_opportunity";
    else if (!confident) reason = "low_confidence";
    else if (analysis.target !== "self") reason = "not_about_user";
    else if (!scheduled && analysis.mainAnswerAddressed)
      reason = "already_addressed";
    else if (
      !evidenceValid &&
      !(
        analysis.opportunityType === "contextual_reminder" &&
        analysis.memoryIds?.length &&
        analysis.memoryIds.every((id) => knownIds.has(id))
      )
    )
      reason = "unconfirmed_evidence";
    else if (!analysis.response.trim()) reason = "empty_response";
    else if (
      cooling &&
      (analysis.action === "care" ||
        !(trigger.length && analysis.newSituation && analysis.bypassCooldown))
    )
      reason = "cooldown";
    else if (!scheduled && contactPreference === "space") reason = "cooldown";
    else if (
      analysis.action === "supplement" &&
      (!settings.inlineCompanionEnabled ||
        !answer?.turnComplete ||
        task === "proactive_action")
    )
      reason = "supplement_disabled";
    else if (analysis.action === "care" && !settings.proactiveContactEnabled)
      reason = "contact_disabled";
    else if (
      !scheduled &&
      store
        .listMichoTimeline({ limit: 100 })
        .some(
          (event) =>
            event.status === "generated" &&
            event.kind !== "relationship" &&
            event.userRef.sourceId === user.sourceId &&
            event.userRef.sessionId === user.sessionId &&
            event.userRef.messageId === user.messageId &&
            event.userRef.revision === user.revision,
        )
    )
      reason = "duplicate_action";
    const relationshipChange =
      direct &&
      confident &&
      evidenceValid &&
      analysis.relationshipChange &&
      MICHO_RELATIONSHIP_DIMENSIONS.every(
        (key) =>
          Number.isFinite(analysis.relationshipChange[key]) &&
          Math.abs(analysis.relationshipChange[key]) <= 5,
      )
        ? analysis.relationshipChange
        : null;
    const generated = !direct && reason === "companion_opportunity";
    const userCooldown = direct && store.getMichoDecision(cooldownKey(user));
    const revisesCooldown =
      !userCooldown &&
      settings.proactiveContactEnabled &&
      direct &&
      evidenceValid &&
      (confident || analysis.cooldownMinutes != null);
    const preservePlan =
      !!userCooldown ||
      (direct && !settings.proactiveContactEnabled) ||
      (!scheduled &&
        (!direct || !revisesCooldown) &&
        (settings.proactiveContactEnabled ||
          (contactPreference !== "space" &&
            !["companion_opportunity", "no_opportunity"].includes(reason))));
    const event = store.saveMichoDecision({
      id: randomUUID(),
      eventKey,
      bindingKey: michoBindingKey(binding),
      expectedRevision: state.revision,
      userRef: refOf(user),
      answerRef: answer ? refOf(answer) : null,
      kind: direct
        ? "relationship"
        : generated
          ? analysis.action
          : "suppressed",
      status: generated ? "generated" : "suppressed",
      reason:
        reason === "companion_opportunity" || direct
          ? clip(analysis.reason ?? reason, 300)
          : reason,
      response: generated ? analysis.response : null,
      analysis,
      trigger,
      createdAt: new Date(now()).toISOString(),
      nextEligibleAt: analysis.nextEligibleAt ?? null,
      scheduleCare: settings.proactiveContactEnabled,
      contactPreference:
        direct || scheduled
          ? contactPreference
          : contactPreference === "space"
            ? "space"
            : "unchanged",
      relationshipChange,
      // Emotion confidence does not veto a separately selected, grounded duration.
      revisesCooldown,
      preservePlan,
    });
    return {
      status: event.status,
      reason,
      timeline: event,
      response:
        generated && analysis.action === "supplement"
          ? store.getCompanionEvent(refOf(answer))
          : event,
    };
  }

  async function process(message) {
    const settings = normalizeCompanionSettings(store.getCompanionSettings());
    if (!settings.analysisEnabled) return ignored("disabled");
    if (
      !message ||
      message.ingestionMode !== "live" ||
      message.completion !== "complete" ||
      message.historyKind === "replay"
    )
      return ignored("not_live_turn");
    const binding = store.getMichoSession();
    if (!binding) return ignored("unbound");
    const direct = message.sessionId === binding.conversationId;
    if (
      !direct &&
      (settings.michoSourceIds.includes(message.sourceId) ||
        store.getConversation(message.sourceId, message.sessionId)
          ?.agentIdentity?.id === binding.profileId)
    )
      return ignored("micho_source");
    if (message.role === "user") return ignored("waiting_for_answer");
    if (message.role !== "assistant" || !message.turnComplete)
      return ignored("not_live_turn");
    if (
      !direct &&
      !settings.inlineCompanionEnabled &&
      !settings.proactiveContactEnabled
    )
      return ignored("contact_disabled");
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
    const eventKey = JSON.stringify([
      direct ? "relationship" : "turn",
      refOf(message),
    ]);
    try {
      authorize(user, message);
    } catch (error) {
      if (error instanceof MemoryError) return ignored("unauthorized");
      throw error;
    }
    const request = direct && parseMichoCooldownRequest(user.text);
    if (
      request &&
      store.michoMessageIsNew(refOf(user)) &&
      !store.getMichoDecision(cooldownKey(user))
    ) {
      const current = store.getMichoPersonality(),
        at = now();
      store.saveMichoDecision({
        id: randomUUID(),
        eventKey: cooldownKey(user),
        bindingKey: michoBindingKey(binding),
        expectedRevision: current.revision,
        userRef: refOf(user),
        answerRef: refOf(message),
        kind: "cooldown",
        status: "suppressed",
        reason: request.evidence,
        response: null,
        analysis: null,
        trigger: [],
        createdAt: new Date(at).toISOString(),
        nextEligibleAt: settings.proactiveContactEnabled
          ? new Date(at + Math.max(1, request.minutes * 60000)).toISOString()
          : null,
        scheduleCare: settings.proactiveContactEnabled,
        contactPreference: "unchanged",
        relationshipChange: null,
        revisesCooldown: settings.proactiveContactEnabled,
        preservePlan: !settings.proactiveContactEnabled,
        cooldownRequest: request,
      });
    }
    const pendingPlan = store.getMichoPersonality().pendingAction;
    if (pendingPlan) pendingEvidence(pendingPlan);
    const state = settings.proactiveContactEnabled
      ? store.refreshMichoCooldown(now())
      : store.getMichoPersonality();
    const required =
      !direct &&
      settings.proactiveContactEnabled &&
      (!state.nextEligibleAt || Date.parse(state.nextEligibleAt) <= now());
    if (required && !store.getMichoDecision(eventKey)) {
      if (state.pendingAction && state.pendingAction.eventKey !== eventKey)
        return ignored("action_pending");
      store.reserveMichoAction({
        eventKey,
        userRef: refOf(user),
        answerRef: refOf(message),
        now: now(),
      });
    }
    if (
      !direct &&
      !required &&
      !settings.inlineCompanionEnabled &&
      !store.getMichoDecision(eventKey)
    )
      return ignored("cooldown");
    try {
      const result = await evaluate({
        user,
        answer: message,
        task: direct
          ? "relationship_update"
          : required
            ? "proactive_action"
            : "completed_exchange",
        trigger: direct ? [] : matchMichoSuddenChange(user.text),
        eventKey,
      });
      if (
        required &&
        ["unauthorized", "evidence_changed", "analysis_started_later"].includes(
          result.reason,
        )
      )
        store.cancelMichoAction(store.getMichoPersonality().pendingAction?.id);
      return result;
    } catch (error) {
      if (required)
        store.failMichoAction(
          store.getMichoPersonality().pendingAction?.id,
          now(),
        );
      throw error;
    }
  }

  async function due() {
    const settings = normalizeCompanionSettings(store.getCompanionSettings());
    if (!settings.analysisEnabled || !settings.proactiveContactEnabled)
      return ignored("disabled");
    const binding = store.getMichoSession();
    if (!binding) return ignored("unbound");
    const state = store.refreshMichoCooldown(now());
    const plan = state.pendingAction;
    if (!plan) return ignored("waiting_for_general");
    const evidence = pendingEvidence(plan);
    if (!evidence) return ignored("evidence_changed");
    if (plan.retryAt > now()) return ignored("not_due");
    const { user, answer } = evidence;
    try {
      const result = await evaluate({
        user,
        answer,
        task: "proactive_action",
        eventKey: plan.eventKey,
        plan,
      });
      if (
        ["unauthorized", "evidence_changed", "analysis_started_later"].includes(
          result.reason,
        )
      )
        store.cancelMichoAction(plan.id);
      return result;
    } catch (error) {
      store.failMichoAction(plan.id, now());
      onFailure({
        stage: "proactive_action",
        code: error instanceof MemoryError ? error.code : "UNAVAILABLE",
      });
      throw error;
    }
  }

  return Object.freeze({
    processTurn: (message) =>
      serialize(message ? JSON.stringify(refOf(message)) : "missing", () =>
        process(message),
      ),
    processDue: () => serialize("due", due),
  });
}
