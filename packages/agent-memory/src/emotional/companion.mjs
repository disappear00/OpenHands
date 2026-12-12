import { randomUUID } from "node:crypto";
import {
  DEFAULT_COMPANION_SETTINGS,
  DEFAULT_EMOTION_KEYWORDS,
  normalizeCompanionSettings,
} from "./settings.mjs";
import { buildTemporalContext, localDay } from "./temporal-context.mjs";
export {
  DEFAULT_COMPANION_SETTINGS,
  normalizeCompanionSettings,
} from "./settings.mjs";

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function hasAny(value, terms) {
  const normalized = value.toLowerCase();
  return terms.some((term) => normalized.includes(term.toLowerCase()));
}

function quotedOrReported(value) {
  return (
    /(?:他说|她说|他们说|有人说|he said|she said|they said)/i.test(value) ||
    /^\s*["“‘]/u.test(value)
  );
}

/**
 * A conservative local fallback. It is intentionally not enabled by the
 * worker unless the user has enabled emotional analysis. A future model
 * provider can implement the same result shape without changing policy or
 * persistence.
 */
export function analyzeEmotionWithKeywords(message) {
  const rules = message?.keywordRules ?? DEFAULT_EMOTION_KEYWORDS;
  message = message?.message ?? message;
  const value = text(message?.text);
  if (!value || message?.role !== "user") return null;
  if (quotedOrReported(value))
    return {
      signal: "none",
      suggestedAction: "none",
      target: "other",
      confidence: "low",
      intensity: "unknown",
    };
  if (hasAny(value, rules.distress)) {
    return {
      signal: "distress",
      suggestedAction: "check_in",
      target: "self",
      confidence: "medium",
      intensity: hasAny(value, rules.highIntensity) ? "high" : "medium",
    };
  }
  if (hasAny(value, rules.positive)) {
    return {
      signal: "positive",
      suggestedAction: "celebrate",
      target: "self",
      confidence: "medium",
      intensity: "medium",
    };
  }
  return null;
}

function clockMinutes(value) {
  const match = /^(\d\d?):(\d\d)$/u.exec(value ?? "");
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? hour * 60 + minute : null;
}

export function inQuietHours(now, quietHours, timeZone = "UTC") {
  if (!quietHours) return false;
  const start = clockMinutes(quietHours.start);
  const end = clockMinutes(quietHours.end);
  if (start === null || end === null || !Number.isFinite(now)) return false;
  const [hour, minute] = buildTemporalContext(now, { timeZone })
    .localTime.split(":")
    .map(Number);
  const current = hour * 60 + minute;
  return start === end
    ? true
    : start < end
      ? current >= start && current < end
      : current >= start || current < end;
}

export function buildEmotionObservation({
  message,
  analysis,
  now = Date.now(),
  settings = DEFAULT_COMPANION_SETTINGS,
  analyzerVersion = "keywords-v1",
}) {
  if (
    !message?.ref ||
    message.role !== "user" ||
    message.ingestionMode !== "live" ||
    message.completion !== "complete"
  )
    return null;
  if (
    !analysis ||
    !["none", "distress", "positive"].includes(analysis.signal) ||
    !["none", "check_in", "celebrate"].includes(analysis.suggestedAction)
  )
    return null;
  if (analysis.signal === "none" || analysis.suggestedAction === "none")
    return null;
  const normalized = normalizeCompanionSettings(settings);
  const createdAt = new Date(now).toISOString();
  return {
    id: randomUUID(),
    ref: structuredClone(message.ref),
    signal: analysis.signal,
    intensity: analysis.intensity ?? "unknown",
    confidence: analysis.confidence ?? "unknown",
    target: analysis.target ?? "unknown",
    suggestedAction: analysis.suggestedAction,
    analyzerVersion,
    status: "active",
    expiresAt: new Date(now + normalized.observationTtlMs).toISOString(),
    createdAt,
  };
}

function sameDayUtc(value, now, timeZone) {
  return localDay(Date.parse(value), timeZone) === localDay(now, timeZone);
}

export function evaluateCareIntent({
  observation,
  existingIntents = [],
  settings,
  now = Date.now(),
}) {
  const normalized = normalizeCompanionSettings(settings);
  if (!normalized.proactiveContactEnabled)
    return { create: false, reason: "contact_disabled" };
  if (!observation || observation.status !== "active")
    return { create: false, reason: "observation_inactive" };
  if (Date.parse(observation.expiresAt) <= now)
    return { create: false, reason: "observation_expired" };
  if (observation.target !== "self")
    return { create: false, reason: "not_about_user" };
  if (normalized.michoSourceIds.includes(observation.ref.sourceId))
    return { create: false, reason: "micho_source" };
  if (inQuietHours(now, normalized.quietHours, normalized.timeZone))
    return { create: false, reason: "quiet_hours" };
  if (
    existingIntents.some(
      (intent) =>
        intent.observationId === observation.id ||
        (intent.ref?.sourceId === observation.ref.sourceId &&
          intent.ref?.sessionId === observation.ref.sessionId &&
          intent.ref?.messageId === observation.ref.messageId &&
          !["cancelled", "failed"].includes(intent.status)),
    )
  )
    return { create: false, reason: "duplicate" };
  const recent = existingIntents.filter(
    (intent) =>
      !["cancelled", "failed"].includes(intent.status) &&
      now - Date.parse(intent.createdAt) < normalized.cooldownMs,
  );
  if (recent.length) return { create: false, reason: "cooldown" };
  const today = existingIntents.filter(
    (intent) =>
      !["cancelled", "failed"].includes(intent.status) &&
      sameDayUtc(intent.createdAt, now, normalized.timeZone),
  );
  if (today.length >= normalized.dailyLimit)
    return { create: false, reason: "daily_limit" };
  return {
    create: true,
    reason: `emotion:${observation.signal}:${observation.intensity}`,
  };
}

export function createEmotionWorker({
  store,
  analyzer = analyzeEmotionWithKeywords,
  settingsProvider = () =>
    store.getCompanionSettings() ?? DEFAULT_COMPANION_SETTINGS,
  now = () => Date.now(),
  consumerId = "micho-emotion-v1",
  leaseMs = 15000,
  processTurn,
}) {
  if (
    !store ||
    typeof store.claimMessageChanges !== "function" ||
    typeof analyzer !== "function"
  )
    throw new TypeError("Emotion worker requires a memory store and analyzer");

  async function processOne() {
    const current = now();
    const settings = normalizeCompanionSettings(settingsProvider());
    if (!settings.analysisEnabled) return { status: "disabled" };
    const [job] = store.claimMessageChanges({
      consumerId,
      now: current,
      leaseMs,
      limit: 1,
    });
    if (!job) return { status: "idle" };
    try {
      const message = store.getMessage(job.change.ref);
      if (processTurn && settings.inlineCompanionEnabled) {
        const result = message
          ? await processTurn(message)
          : { status: "ignored", reason: "message_unavailable" };
        store.finishMessageChange({
          consumerId,
          changeId: job.change.id,
          leaseId: job.leaseId,
          status: "done",
          now: now(),
        });
        return result;
      }
      const isMichoMessage =
        message?.sessionId === store.getMichoSession()?.conversationId;
      if (
        !message ||
        isMichoMessage ||
        message.role !== "user" ||
        message.ingestionMode !== "live" ||
        message.completion !== "complete"
      ) {
        store.finishMessageChange({
          consumerId,
          changeId: job.change.id,
          leaseId: job.leaseId,
          status: "done",
          now: current,
        });
        return {
          status: "ignored",
          reason: !message
            ? "message_unavailable"
            : isMichoMessage
              ? "micho_conversation"
              : "not_eligible",
        };
      }
      const evidence = { ...message, ref: job.change.ref };
      const analysis = await analyzer({
        message: evidence,
        ref: job.change.ref,
        keywordRules: settings.keywordRules,
      });
      const observation = buildEmotionObservation({
        message: evidence,
        analysis,
        now: current,
        settings,
        analyzerVersion: analysis?.analyzerVersion ?? "provider-v1",
      });
      if (!observation) {
        store.finishMessageChange({
          consumerId,
          changeId: job.change.id,
          leaseId: job.leaseId,
          status: "done",
          now: current,
        });
        return { status: "ignored", reason: "no_observation" };
      }
      const saved = store.saveEmotionObservation(observation);
      const decision = evaluateCareIntent({
        observation: saved,
        existingIntents: store.listCareIntents(),
        settings,
        now: current,
      });
      let intent = null;
      if (decision.create)
        intent = store.createCareIntent({
          id: randomUUID(),
          observationId: saved.id,
          ref: saved.ref,
          reason: decision.reason,
          status: "queued",
          createdAt: new Date(current).toISOString(),
        });
      store.finishMessageChange({
        consumerId,
        changeId: job.change.id,
        leaseId: job.leaseId,
        status: "done",
        now: current,
      });
      return { status: "observed", observation: saved, decision, intent };
    } catch (error) {
      store.finishMessageChange({
        consumerId,
        changeId: job.change.id,
        leaseId: job.leaseId,
        status: "failed",
        now: now(),
      });
      throw error;
    }
  }

  return Object.freeze({ processOne });
}
