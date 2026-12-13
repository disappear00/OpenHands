import { companionSettingsValid } from "./emotional/settings.mjs";
import { MICHO_RELATIONSHIP_DIMENSIONS } from "./emotional/personality-state.mjs";
export {
  MICHO_EXECUTION_TAG,
  MICHO_AGENT_NAME,
} from "./companion-constants.mjs";
export { DEFAULT_EMOTION_KEYWORDS } from "./emotional/settings.mjs";
export {
  buildMichoPersona,
  getMichoUserPersona,
  MICHO_INTERNAL_SUFFIX,
} from "./emotional/personality-prompt.mjs";
export { MICHO_RELATIONSHIP_DIMENSIONS } from "./emotional/personality-state.mjs";
export {
  DEFAULT_MICHO_CLOSENESS_ANCHORS,
  MAX_MICHO_ANCHOR_DESCRIPTION_LENGTH,
} from "./emotional/closeness-anchors.mjs";
export {
  createMichoCarePrompt,
  isMichoCarePrompt,
} from "./emotional/care-prompt.mjs";

const PREFIX = "/api/agent-memory/v1";
const MAX_BYTES = 1024 * 1024;
const CARD_CHAT_PATH = "/companion/personality/chat";
const MESSAGES = {
  VALIDATION: "Invalid memory service data.",
  UNAUTHORIZED: "Memory service authentication required.",
  FORBIDDEN: "Memory access is not authorized.",
  CONFLICT: "Memory state changed; refresh before retrying.",
  UNAVAILABLE: "Memory service is unavailable.",
  UNSUPPORTED_SOURCE: "Memory protocol is not supported.",
};

export class MemoryError extends Error {
  constructor(code, status) {
    super(MESSAGES[code] ?? MESSAGES.UNAVAILABLE);
    this.name = "MemoryError";
    this.code = Object.hasOwn(MESSAGES, code) ? code : "UNAVAILABLE";
    this.status = status;
  }
}

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const string = (value) => typeof value === "string";
const id = (value) => string(value) && value.length > 0;
const nullableString = (value) => value === null || string(value);
const refValid = (value) =>
  object(value) &&
  ["sourceId", "sessionId", "segmentId", "messageId", "revision"].every((key) =>
    id(value[key]),
  );
const identityValid = (value) =>
  object(value) &&
  id(value.id) &&
  string(value.name) &&
  nullableString(value.version) &&
  (value.protocolVersion === null || Number.isInteger(value.protocolVersion));
const hitValid = (value) =>
  object(value) &&
  refValid(value.ref) &&
  identityValid(value.agentIdentity) &&
  string(value.title) &&
  nullableString(value.projectId) &&
  nullableString(value.sourceTime) &&
  string(value.capturedAt) &&
  string(value.text) &&
  ["active", "archived", "unknown"].includes(value.branchStatus) &&
  typeof value.truncated === "boolean";
const pageValid = (value) =>
  object(value) &&
  Array.isArray(value.hits) &&
  value.hits.every(hitValid) &&
  nullableString(value.nextCursor) &&
  typeof value.truncated === "boolean";
const excerptValid = (value) =>
  object(value) &&
  Array.isArray(value.messages) &&
  value.messages.every(hitValid) &&
  typeof value.truncated === "boolean";

function endpoint(baseUrl) {
  try {
    const url = new URL(baseUrl);
    if (
      url.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !["/", PREFIX, `${PREFIX}/`].includes(url.pathname)
    ) {
      throw new MemoryError("VALIDATION");
    }
    return `${url.origin}${PREFIX}`;
  } catch {
    throw new MemoryError("VALIDATION");
  }
}

async function readJson(response) {
  if (!response.body) throw new MemoryError("VALIDATION", response.status);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        throw new MemoryError("VALIDATION", response.status);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let position = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, position);
      position += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof MemoryError) throw error;
    if (error?.name === "AbortError" || error?.name === "TimeoutError")
      throw new MemoryError("UNAVAILABLE");
    throw new MemoryError("VALIDATION", response.status);
  } finally {
    reader.releaseLock();
  }
}

function statusCode(status) {
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 409) return "CONFLICT";
  if ([400, 413, 422].includes(status)) return "VALIDATION";
  if (status === 426) return "UNSUPPORTED_SOURCE";
  return "UNAVAILABLE";
}

/** Local companion client. Never includes untrusted response bodies in errors. */
function transport({ baseUrl, token, timeoutMs }, anonymous = false) {
  const base = endpoint(baseUrl);
  const readTimeoutMs = timeoutMs === undefined ? 2000 : timeoutMs;
  if (
    (!anonymous && (!id(token) || /[\r\n]/.test(token))) ||
    !Number.isInteger(readTimeoutMs) ||
    readTimeoutMs < 1 ||
    readTimeoutMs > 60000
  )
    throw new MemoryError("VALIDATION");
  let verified = false;
  const headers = {
    "content-type": "application/json",
    ...(anonymous ? {} : { authorization: `Bearer ${token}` }),
  };

  async function exchange(
    path,
    body,
    signal,
    method = body === undefined ? "GET" : "POST",
  ) {
    let response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal,
        redirect: "error",
      });
    } catch {
      throw new MemoryError("UNAVAILABLE");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new MemoryError(statusCode(response.status), response.status);
    }
    return response.status === 204 ? null : readJson(response);
  }

  async function request(
    path,
    body,
    valid,
    method = body === undefined ? "GET" : "POST",
    externalSignal,
  ) {
    let encoded;
    try {
      encoded = JSON.stringify(body);
    } catch {
      throw new MemoryError("VALIDATION");
    }
    if (
      (body !== undefined && encoded === undefined) ||
      (encoded !== undefined &&
        new TextEncoder().encode(encoded).byteLength > MAX_BYTES)
    )
      throw new MemoryError("VALIDATION");
    // Opening a card creates a full-profile chat and writes its first message.
    // Keep ordinary reads fast, without reporting a slow successful creation as
    // a failure. Explicit caller deadlines still apply to every operation.
    const deadline = AbortSignal.timeout(
      path === CARD_CHAT_PATH && timeoutMs === undefined
        ? 60000
        : readTimeoutMs,
    );
    const signal = externalSignal
      ? AbortSignal.any([deadline, externalSignal])
      : deadline;
    if (!verified) {
      const info = await exchange("/healthz", undefined, signal);
      if (!object(info) || !Number.isInteger(info.protocolVersion))
        throw new MemoryError("VALIDATION");
      if (info.protocolVersion !== 1)
        throw new MemoryError("UNSUPPORTED_SOURCE");
      verified = true;
    }
    const result = await exchange(path, encoded, signal, method);
    if (!valid(result)) throw new MemoryError("VALIDATION");
    return result;
  }

  return request;
}

export async function pairMemoryService(options) {
  if (!id(options?.code) || options.code.length > 512)
    throw new MemoryError("VALIDATION");
  return transport(options, true)(
    "/pair",
    { code: options.code },
    (value) =>
      object(value) &&
      id(value.token) &&
      id(value.tokenId) &&
      id(value.credentialFile),
  );
}

export function createMemoryClient(options) {
  const request = transport(options);
  return Object.freeze({
    getMichoContext(input, options = {}) {
      if (!object(input) || !id(input.sourceId) || !id(input.sessionId))
        throw new MemoryError("VALIDATION");
      return request(
        "/companion/context",
        input,
        (value) =>
          object(value) &&
          object(value.temporal) &&
          Array.isArray(value.memories) &&
          Array.isArray(value.companionHistory) &&
          Array.isArray(value.emotionTrend) &&
          typeof value.truncated === "boolean",
        "POST",
        options.signal,
      );
    },
    searchCompanionEvents(input, options = {}) {
      if (!object(input) || !id(input.sourceId) || !id(input.sessionId))
        throw new MemoryError("VALIDATION");
      return request(
        "/companion/events/search",
        input,
        (value) =>
          object(value) &&
          Array.isArray(value.items) &&
          typeof value.truncated === "boolean",
        "POST",
        options.signal,
      );
    },
    async searchConversations(input, options = {}) {
      if (
        !object(input) ||
        !string(input.query) ||
        !["recent", "relevance"].includes(input.sort)
      )
        throw new MemoryError("VALIDATION");
      for (const field of [
        "sourceId",
        "sessionId",
        "projectId",
        "agentIdentityId",
        "agentName",
      ])
        if (input[field] !== undefined && !id(input[field]))
          throw new MemoryError("VALIDATION");
      return request(
        "/conversations/search",
        input,
        pageValid,
        "POST",
        options.signal,
      );
    },
    async getExcerpt(ref, options = {}) {
      if (!refValid(ref)) throw new MemoryError("VALIDATION");
      return request(
        "/conversations/excerpt",
        ref,
        excerptValid,
        "POST",
        options.signal,
      );
    },
  });
}

const sourceViewValid = (value) =>
  object(value) &&
  object(value.config) &&
  id(value.config.id) &&
  identityValid(value.config.agentIdentity) &&
  typeof value.config.enabled === "boolean" &&
  object(value.status) &&
  value.status.sourceId === value.config.id &&
  [
    "paused",
    "syncing",
    "ready",
    "unavailable",
    "unsupported",
    "capture_gap",
    "completeness_unknown",
  ].includes(value.status.state);
const conversationFiltersValid = (value) =>
  object(value) &&
  Array.isArray(value.agents) &&
  value.agents.every(
    (agent) => object(agent) && id(agent.id) && string(agent.name),
  ) &&
  Array.isArray(value.sessions) &&
  value.sessions.every(
    (session) =>
      object(session) &&
      id(session.sourceId) &&
      id(session.id) &&
      string(session.title) &&
      id(session.agentId) &&
      (session.projectId === null || id(session.projectId)),
  ) &&
  Array.isArray(value.projects) &&
  value.projects.every(id);
const empty = (value) => value === null;
const observationValid = (value) =>
  object(value) &&
  id(value.id) &&
  refValid(value.ref) &&
  ["none", "distress", "positive"].includes(value.signal) &&
  ["low", "medium", "high", "unknown"].includes(value.intensity) &&
  ["low", "medium", "high", "unknown"].includes(value.confidence) &&
  ["self", "other", "quoted", "unknown"].includes(value.target) &&
  ["none", "check_in", "celebrate"].includes(value.suggestedAction) &&
  id(value.analyzerVersion) &&
  ["active", "expired", "retracted"].includes(value.status) &&
  string(value.expiresAt) &&
  string(value.createdAt);
const intentValid = (value) =>
  object(value) &&
  id(value.id) &&
  id(value.observationId) &&
  refValid(value.ref) &&
  id(value.reason) &&
  ["queued", "processing", "dispatched", "cancelled", "failed"].includes(
    value.status,
  ) &&
  string(value.createdAt) &&
  Number.isFinite(value.notBefore) &&
  (value.feedback === undefined ||
    ["helpful", "not_now", "incorrect", "dismissed"].includes(
      value.feedback,
    )) &&
  (value.conversationId === undefined || id(value.conversationId)) &&
  (value.dispatchedAt === undefined ||
    (string(value.dispatchedAt) &&
      Number.isFinite(Date.parse(value.dispatchedAt))));
const michoSessionValid = (value) =>
  value === null ||
  (object(value) &&
    id(value.conversationId) &&
    id(value.profileId) &&
    (value.backendId === null || id(value.backendId)) &&
    string(value.updatedAt));
const michoIdentityValid = (value) =>
  value === null ||
  (object(value) &&
    id(value.profileId) &&
    (value.backendId === null || id(value.backendId)) &&
    string(value.updatedAt) &&
    Number.isFinite(Date.parse(value.updatedAt)));
const michoTimelineValid = (value) =>
  object(value) &&
  id(value.id) &&
  refValid(value.userRef) &&
  (value.answerRef === null || refValid(value.answerRef)) &&
  ["relationship", "cooldown", "supplement", "care", "suppressed"].includes(
    value.kind,
  ) &&
  ["generated", "suppressed", "retracted"].includes(value.status) &&
  nullableString(value.response) &&
  string(value.reason) &&
  string(value.createdAt) &&
  Number.isFinite(Date.parse(value.createdAt)) &&
  Number.isFinite(value.closenessChange) &&
  object(value.dimensionChanges) &&
  MICHO_RELATIONSHIP_DIMENSIONS.every((key) =>
    Number.isFinite(value.dimensionChanges[key]),
  ) &&
  (value.nextEligibleAt === null ||
    (string(value.nextEligibleAt) &&
      Number.isFinite(Date.parse(value.nextEligibleAt)))) &&
  (value.chat === undefined ||
    (object(value.chat) &&
      id(value.chat.conversationId) &&
      ["unopened", "creating", "failed", "ready"].includes(value.chat.status)));
export function createMemoryAdminClient(options) {
  const request = transport(options);
  return Object.freeze({
    ...createMemoryClient(options),
    getMichoIdentity: () =>
      request("/companion/identity", undefined, michoIdentityValid),
    setMichoIdentity(input) {
      if (!input || !michoIdentityValid(input) || !id(input.backendId))
        throw new MemoryError("VALIDATION");
      return request("/companion/identity", input, michoIdentityValid, "PUT");
    },
    openMichoCardChat(eventId, identity) {
      if (
        !id(eventId) ||
        !identity ||
        !michoIdentityValid(identity) ||
        !id(identity.backendId)
      )
        throw new MemoryError("VALIDATION");
      return request(
        CARD_CHAT_PATH,
        { id: eventId, identity },
        (value) =>
          object(value) &&
          id(value.conversationId) &&
          value.profileId === identity.profileId &&
          value.backendId === identity.backendId,
      );
    },
    getMichoPersonality() {
      return request(
        "/companion/personality",
        undefined,
        (value) =>
          object(value) &&
          (michoIdentityValid(value.binding) ||
            michoSessionValid(value.binding)) &&
          object(value.state) &&
          Number.isFinite(value.state.closeness) &&
          value.state.closeness >= 0 &&
          value.state.closeness <= 100 &&
          object(value.state.dimensions) &&
          MICHO_RELATIONSHIP_DIMENSIONS.every(
            (key) =>
              Number.isFinite(value.state.dimensions[key]) &&
              value.state.dimensions[key] >= 0 &&
              value.state.dimensions[key] <= 100,
          ) &&
          Number.isInteger(value.state.revision) &&
          typeof value.state.contactPaused === "boolean" &&
          (value.state.nextEligibleAt === null ||
            (string(value.state.nextEligibleAt) &&
              Number.isFinite(Date.parse(value.state.nextEligibleAt)))) &&
          Array.isArray(value.timeline) &&
          value.timeline.every(michoTimelineValid),
      );
    },
    provideMichoFeedback(id, feedback) {
      return request(
        "/companion/personality/feedback",
        { id, feedback },
        michoTimelineValid,
      );
    },
    setMichoCloseness(input) {
      if (
        !object(input) ||
        !(
          michoIdentityValid(input.binding) || michoSessionValid(input.binding)
        ) ||
        !input.binding ||
        !Number.isFinite(input.score) ||
        input.score < 0 ||
        input.score > 100 ||
        !Number.isInteger(input.expectedRevision) ||
        input.expectedRevision < 0
      )
        throw new MemoryError("VALIDATION");
      return request(
        "/companion/personality/closeness",
        input,
        (value) =>
          object(value) &&
          Number.isFinite(value.closeness) &&
          value.closeness >= 0 &&
          value.closeness <= 100 &&
          Number.isInteger(value.revision) &&
          object(value.dimensions) &&
          MICHO_RELATIONSHIP_DIMENSIONS.every(
            (key) =>
              Number.isFinite(value.dimensions[key]) &&
              value.dimensions[key] >= 0 &&
              value.dimensions[key] <= 100,
          ),
        "PUT",
      );
    },
    listConversationFilters: () =>
      request("/conversations/filters", undefined, conversationFiltersValid),
    listSources: () =>
      request(
        "/sources",
        undefined,
        (value) => Array.isArray(value) && value.every(sourceViewValid),
      ),
    setSource(input) {
      if (!object(input) || !id(input.id)) throw new MemoryError("VALIDATION");
      return request("/sources", input, sourceViewValid);
    },
    pauseSource(sourceId, paused) {
      if (!id(sourceId) || typeof paused !== "boolean")
        throw new MemoryError("VALIDATION");
      return request(
        `/sources/${encodeURIComponent(sourceId)}`,
        { enabled: !paused },
        sourceViewValid,
        "PATCH",
      );
    },
    revokeToken(tokenId) {
      if (!id(tokenId)) throw new MemoryError("VALIDATION");
      return request(
        `/tokens/${encodeURIComponent(tokenId)}`,
        undefined,
        empty,
        "DELETE",
      ).then(() => undefined);
    },
    getCompanionSettings: () =>
      request("/companion/settings", undefined, companionSettingsValid),
    setCompanionSettings(input) {
      if (!companionSettingsValid(input)) throw new MemoryError("VALIDATION");
      return request(
        "/companion/settings",
        input,
        companionSettingsValid,
        "PUT",
      );
    },
    listEmotionObservations(status) {
      if (
        status !== undefined &&
        !["active", "expired", "retracted"].includes(status)
      )
        throw new MemoryError("VALIDATION");
      return request(
        `/companion/observations${status ? `?status=${encodeURIComponent(status)}` : ""}`,
        undefined,
        (value) => Array.isArray(value) && value.every(observationValid),
      );
    },
    listCareIntents(status) {
      if (
        status !== undefined &&
        !["queued", "processing", "dispatched", "cancelled", "failed"].includes(
          status,
        )
      )
        throw new MemoryError("VALIDATION");
      return request(
        `/companion/intents${status ? `?status=${encodeURIComponent(status)}` : ""}`,
        undefined,
        (value) => Array.isArray(value) && value.every(intentValid),
      );
    },
    provideCareFeedback(intentId, feedback, expectedStatus) {
      if (
        !id(intentId) ||
        !["helpful", "not_now", "incorrect", "dismissed"].includes(feedback) ||
        (expectedStatus !== undefined &&
          ![
            "queued",
            "processing",
            "dispatched",
            "cancelled",
            "failed",
          ].includes(expectedStatus))
      )
        throw new MemoryError("VALIDATION");
      return request(
        `/companion/intents/${encodeURIComponent(intentId)}/feedback`,
        { feedback, ...(expectedStatus ? { expectedStatus } : {}) },
        intentValid,
      );
    },
    getMichoSession: () =>
      request("/companion/session", undefined, michoSessionValid),
    migrateMichoSession(input) {
      if (
        !object(input) ||
        !input.from ||
        !input.to ||
        !michoSessionValid(input.from) ||
        !michoSessionValid(input.to)
      )
        throw new MemoryError("VALIDATION");
      return request("/companion/session/migrate", input, michoSessionValid);
    },
    clearMichoSession(conversationId, backendId) {
      if (!id(conversationId) || !(backendId === null || id(backendId)))
        throw new MemoryError("VALIDATION");
      return request(
        "/companion/session",
        { conversationId, backendId },
        empty,
        "DELETE",
      ).then(() => undefined);
    },
    setMichoSession(input) {
      if (!michoSessionValid(input) || input === null)
        throw new MemoryError("VALIDATION");
      return request("/companion/session", input, michoSessionValid, "PUT");
    },
  });
}
