import { randomUUID } from "node:crypto";

const textUpdate = (update) =>
  update?.sessionUpdate === "agent_message_chunk" &&
  update.content?.type === "text" &&
  typeof update.content.text === "string";
const key = (sessionId, messageId) => `${sessionId}:${messageId}`;

export function createAcpCapture({
  sourceId,
  sessionRegistry,
  ingestClient,
  maxBufferedBytes = 1024 * 1024,
}) {
  const turns = new Map();
  const batches = new Map();
  let bufferedBytes = 0;
  let overflow = false;
  function batch(sessionId) {
    if (!batches.has(sessionId)) {
      const segment = sessionRegistry.segment(sessionId, "live");
      batches.set(sessionId, {
        conversations: [],
        segments: [{ ...segment, sourceId, sessionId }],
        messages: [],
        captureReports: [],
        streamId: `acp:${sourceId}`,
        nextCursor: null,
      });
    }
    return batches.get(sessionId);
  }
  function observe(direction, frame) {
    const params = frame?.params;
    const sessionId = params?.sessionId;
    const update = params?.update;
    if (!sessionId) return;
    if (frame?.method === "session/prompt" && direction === "client_to_agent") {
      const prompt = Array.isArray(params.prompt) ? params.prompt : [];
      const text = prompt
        .filter(
          (item) => item?.type === "text" && typeof item.text === "string",
        )
        .map((item) => item.text)
        .join("\n");
      if (!text) return;
      const messageId =
        typeof params.messageId === "string" && params.messageId
          ? params.messageId
          : `prompt:${randomUUID()}`;
      const identity = key(sessionId, messageId);
      turns.set(identity, {
        text,
        sessionId,
        messageId,
        direction,
        completion: "complete",
      });
      return;
    }
    if (!update) return;
    if (update.sessionUpdate === "replay_unavailable") {
      batch(sessionId).captureReports.push({
        id: `replay-gap:${sessionId}`,
        sourceId,
        sessionId,
        segmentId: sessionRegistry.segment(sessionId, "replay").id,
        captureEpochId: randomUUID(),
        status: "gap",
        reason: "relay_exit",
        occurredAt: new Date().toISOString(),
        lostRefs: [],
        coverageRefs: [],
        coveredReportIds: [],
      });
      return;
    }
    if (!textUpdate(update)) return;
    const messageId =
      typeof update.messageId === "string" && update.messageId
        ? update.messageId
        : randomUUID();
    const identity = key(sessionId, messageId);
    const previous = turns.get(identity) ?? {
      text: "",
      sessionId,
      messageId,
      direction,
      completion: "incomplete",
    };
    previous.text += update.content.text;
    turns.set(identity, previous);
    bufferedBytes += Buffer.byteLength(update.content.text, "utf8");
    if (bufferedBytes > maxBufferedBytes) {
      overflow = true;
      turns.clear();
      bufferedBytes = 0;
      batch(sessionId).captureReports.push({
        id: `overflow:${sessionId}`,
        sourceId,
        sessionId,
        segmentId: batch(sessionId).segments[0].id,
        captureEpochId: batch(sessionId).segments[0].captureEpochId,
        status: "gap",
        reason: "buffer_overflow",
        occurredAt: new Date().toISOString(),
        lostRefs: [],
        coverageRefs: [],
        coveredReportIds: [],
      });
    }
  }
  async function flush() {
    for (const current of batches.values()) current.messages = [];
    for (const turn of turns.values()) {
      const current = batch(turn.sessionId);
      current.messages.push({
        sourceId,
        sessionId: turn.sessionId,
        segmentId: current.segments[0].id,
        messageId: turn.messageId,
        revision: "r1",
        role: turn.direction === "client_to_agent" ? "user" : "assistant",
        text: turn.text,
        sourceTime: null,
        capturedAt: new Date().toISOString(),
        identityKind: "capture",
        parentMessageId: null,
        branchId: null,
        historyKind: "live",
        ingestionMode: "live",
        completion: turn.completion ?? "incomplete",
      });
    }
    for (const current of batches.values()) await ingestClient.ingest(current);
    turns.clear();
    batches.clear();
    bufferedBytes = 0;
    overflow = false;
  }
  return Object.freeze({
    observe,
    flush,
    close() {
      turns.clear();
      batches.clear();
    },
  });
}
