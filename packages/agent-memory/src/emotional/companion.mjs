import { randomUUID } from "node:crypto";

export const DEFAULT_COMPANION_SETTINGS = Object.freeze({
  analysisEnabled: false,
  proactiveContactEnabled: false,
  cooldownMs: 60 * 60 * 1000,
  dailyLimit: 3,
  observationTtlMs: 24 * 60 * 60 * 1000,
  quietHours: null,
  michoSourceIds: [],
});

const DISTRESS_TERMS = ["难过", "崩溃", "焦虑", "压力", "挫败", "好烦", "烦死", "累死", "不想活", "失望"];
const POSITIVE_TERMS = ["开心", "太棒", "成功了", "好喜欢", "谢谢你", "松了一口气", "释然"];
const HIGH_INTENSITY_TERMS = ["崩溃", "烦死", "累死", "不想活"];

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function hasAny(value, terms) {
  return terms.some((term) => value.includes(term));
}

function quotedOrReported(value) {
  return /(?:他说|她说|他们说|有人说|he said|she said|they said)/i.test(value) || /^\s*["“‘]/u.test(value);
}

/**
 * A conservative local fallback. It is intentionally not enabled by the
 * worker unless the user has enabled emotional analysis. A future model
 * provider can implement the same result shape without changing policy or
 * persistence.
 */
export function analyzeEmotionWithKeywords(message) {
  message = message?.message ?? message;
  const value = text(message?.text);
  if (!value || message?.role !== "user") return null;
  if (quotedOrReported(value)) return { signal: "none", suggestedAction: "none", target: "other", confidence: "low", intensity: "unknown" };
  if (hasAny(value, DISTRESS_TERMS)) {
    return {
      signal: "distress",
      suggestedAction: "check_in",
      target: "self",
      confidence: "medium",
      intensity: hasAny(value, HIGH_INTENSITY_TERMS) ? "high" : "medium",
    };
  }
  if (hasAny(value, POSITIVE_TERMS)) {
    return { signal: "positive", suggestedAction: "celebrate", target: "self", confidence: "medium", intensity: "medium" };
  }
  return null;
}

export function normalizeCompanionSettings(value) {
  const settings = { ...DEFAULT_COMPANION_SETTINGS, ...(value ?? {}) };
  return {
    ...settings,
    analysisEnabled: settings.analysisEnabled === true,
    proactiveContactEnabled: settings.proactiveContactEnabled === true,
    cooldownMs: Number.isFinite(settings.cooldownMs) && settings.cooldownMs >= 0 ? settings.cooldownMs : DEFAULT_COMPANION_SETTINGS.cooldownMs,
    dailyLimit: Number.isInteger(settings.dailyLimit) && settings.dailyLimit >= 0 ? settings.dailyLimit : DEFAULT_COMPANION_SETTINGS.dailyLimit,
    observationTtlMs: Number.isFinite(settings.observationTtlMs) && settings.observationTtlMs > 0 ? settings.observationTtlMs : DEFAULT_COMPANION_SETTINGS.observationTtlMs,
    quietHours: settings.quietHours && typeof settings.quietHours.start === "string" && typeof settings.quietHours.end === "string" ? { start: settings.quietHours.start, end: settings.quietHours.end } : null,
    michoSourceIds: Array.isArray(settings.michoSourceIds) ? settings.michoSourceIds.filter((id) => typeof id === "string" && id) : [],
  };
}

function clockMinutes(value) {
  const match = /^(\d\d?):(\d\d)$/u.exec(value ?? "");
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? hour * 60 + minute : null;
}

function inQuietHours(now, quietHours) {
  if (!quietHours) return false;
  const start = clockMinutes(quietHours.start);
  const end = clockMinutes(quietHours.end);
  if (start === null || end === null || !Number.isFinite(now)) return false;
  const current = new Date(now).getUTCHours() * 60 + new Date(now).getUTCMinutes();
  return start === end ? true : start < end ? current >= start && current < end : current >= start || current < end;
}

export function buildEmotionObservation({ message, analysis, now = Date.now(), settings = DEFAULT_COMPANION_SETTINGS, analyzerVersion = "keywords-v1" }) {
  if (!message?.ref || message.role !== "user" || message.ingestionMode !== "live" || message.completion !== "complete") return null;
  if (!analysis || !["none", "distress", "positive"].includes(analysis.signal) || !["none", "check_in", "celebrate"].includes(analysis.suggestedAction)) return null;
  if (analysis.signal === "none" || analysis.suggestedAction === "none") return null;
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

function sameDayUtc(value, now) {
  const left = new Date(value);
  const right = new Date(now);
  return left.toISOString().slice(0, 10) === right.toISOString().slice(0, 10);
}

export function evaluateCareIntent({ observation, existingIntents = [], settings, now = Date.now() }) {
  const normalized = normalizeCompanionSettings(settings);
  if (!normalized.proactiveContactEnabled) return { create: false, reason: "contact_disabled" };
  if (!observation || observation.status !== "active") return { create: false, reason: "observation_inactive" };
  if (Date.parse(observation.expiresAt) <= now) return { create: false, reason: "observation_expired" };
  if (observation.target !== "self") return { create: false, reason: "not_about_user" };
  if (normalized.michoSourceIds.includes(observation.ref.sourceId)) return { create: false, reason: "micho_source" };
  if (inQuietHours(now, normalized.quietHours)) return { create: false, reason: "quiet_hours" };
  if (existingIntents.some((intent) => intent.observationId === observation.id || (intent.ref?.sourceId === observation.ref.sourceId && intent.ref?.sessionId === observation.ref.sessionId && intent.ref?.messageId === observation.ref.messageId && !["cancelled", "failed"].includes(intent.status)))) return { create: false, reason: "duplicate" };
  const recent = existingIntents.filter((intent) => !["cancelled", "failed"].includes(intent.status) && now - Date.parse(intent.createdAt) < normalized.cooldownMs);
  if (recent.length) return { create: false, reason: "cooldown" };
  const today = existingIntents.filter((intent) => !["cancelled", "failed"].includes(intent.status) && sameDayUtc(intent.createdAt, now));
  if (today.length >= normalized.dailyLimit) return { create: false, reason: "daily_limit" };
  return { create: true, reason: `emotion:${observation.signal}:${observation.intensity}` };
}

export function createEmotionWorker({ store, analyzer = analyzeEmotionWithKeywords, settingsProvider = () => store.getCompanionSettings() ?? DEFAULT_COMPANION_SETTINGS, now = () => Date.now(), consumerId = "micho-emotion-v1", leaseMs = 15000 }) {
  if (!store || typeof store.claimMessageChanges !== "function" || typeof analyzer !== "function") throw new TypeError("Emotion worker requires a memory store and analyzer");

  async function processOne() {
    const current = now();
    const settings = normalizeCompanionSettings(settingsProvider());
    if (!settings.analysisEnabled) return { status: "disabled" };
    const [job] = store.claimMessageChanges({ consumerId, now: current, leaseMs, limit: 1 });
    if (!job) return { status: "idle" };
    try {
      const message = store.getMessage(job.change.ref);
      if (!message || message.role !== "user" || message.ingestionMode !== "live" || message.completion !== "complete") {
        store.finishMessageChange({ consumerId, changeId: job.change.id, leaseId: job.leaseId, status: "done", now: current });
        return { status: "ignored", reason: !message ? "message_unavailable" : "not_eligible" };
      }
      const evidence = { ...message, ref: job.change.ref };
      const analysis = await analyzer({ message: evidence, ref: job.change.ref });
      const observation = buildEmotionObservation({ message: evidence, analysis, now: current, settings, analyzerVersion: analysis?.analyzerVersion ?? "provider-v1" });
      if (!observation) {
        store.finishMessageChange({ consumerId, changeId: job.change.id, leaseId: job.leaseId, status: "done", now: current });
        return { status: "ignored", reason: "no_observation" };
      }
      const saved = store.saveEmotionObservation(observation);
      const decision = evaluateCareIntent({ observation: saved, existingIntents: store.listCareIntents(), settings, now: current });
      let intent = null;
      if (decision.create) intent = store.createCareIntent({ id: randomUUID(), observationId: saved.id, ref: saved.ref, reason: decision.reason, status: "queued", createdAt: new Date(current).toISOString() });
      store.finishMessageChange({ consumerId, changeId: job.change.id, leaseId: job.leaseId, status: "done", now: current });
      return { status: "observed", observation: saved, decision, intent };
    } catch (error) {
      store.finishMessageChange({ consumerId, changeId: job.change.id, leaseId: job.leaseId, status: "failed", now: now() });
      throw error;
    }
  }

  return Object.freeze({ processOne });
}
