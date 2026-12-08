import test from "node:test";
import assert from "node:assert/strict";
import { createAcpCapture } from "../src/acp/capture.mjs";

function registry() {
  return { segment: (sessionId, kind = "live") => ({ id: `${kind}-${sessionId}`, captureEpochId: `${kind}-epoch-${sessionId}`, kind, archived: kind === "replay", startedAt: "2026-12-09T00:00:00Z" }) };
}
function ingestRecorder() {
  const batches = [];
  return { batches, async ingest(batch) { batches.push(batch); } };
}
const update = (sessionId, text, messageId = null) => ({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text }, ...(messageId ? { messageId } : {}) } } });

test("capture assembles visible chunks by message identity without merging repeated utterances", async () => {
  const ingest = ingestRecorder();
  const capture = createAcpCapture({ sourceId: "source-a", sessionRegistry: registry(), ingestClient: ingest, maxBufferedBytes: 1024 * 1024 });
  capture.observe("agent_to_client", update("session-a", "same ", "m1"));
  capture.observe("agent_to_client", update("session-a", "text", "m1"));
  capture.observe("agent_to_client", update("session-a", "same ", "m2"));
  capture.observe("agent_to_client", update("session-a", "text", "m2"));
  await capture.flush();
  assert.deepEqual(ingest.batches.flatMap((batch) => batch.messages).map((message) => message.text), ["same text", "same text"]);
  assert.notEqual(ingest.batches[0].messages[0].messageId, ingest.batches[0].messages[1].messageId);
});

test("tool and thought updates are not captured, while unsupported replay creates an explicit gap", async () => {
  const ingest = ingestRecorder();
  const capture = createAcpCapture({ sourceId: "source-a", sessionRegistry: registry(), ingestClient: ingest, maxBufferedBytes: 1024 * 1024 });
  capture.observe("agent_to_client", { jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-a", update: { sessionUpdate: "tool_call", title: "secret tool" } } });
  capture.observe("agent_to_client", { jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-a", update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "private thought" } } } });
  capture.observe("agent_to_client", { jsonrpc: "2.0", method: "session/update", params: { sessionId: "session-a", update: { sessionUpdate: "replay_unavailable" } } });
  await capture.flush();
  assert.deepEqual(ingest.batches.flatMap((batch) => batch.messages), []);
  assert.equal(ingest.batches.flatMap((batch) => batch.captureReports).some((report) => report.status === "gap"), true);
});

test("capture overflow reports a gap and never stores the oversized text", async () => {
  const ingest = ingestRecorder();
  const capture = createAcpCapture({ sourceId: "source-a", sessionRegistry: registry(), ingestClient: ingest, maxBufferedBytes: 100 });
  capture.observe("agent_to_client", update("session-a", "😀".repeat(1000), "large"));
  await capture.flush();
  assert.deepEqual(ingest.batches.flatMap((batch) => batch.messages), []);
  assert.equal(ingest.batches.flatMap((batch) => batch.captureReports).some((report) => report.reason === "buffer_overflow"), true);
});

test("client-to-agent visible chunks are user messages and retain live provenance", async () => {
  const ingest = ingestRecorder();
  const capture = createAcpCapture({ sourceId: "source-a", sessionRegistry: registry(), ingestClient: ingest, maxBufferedBytes: 1024 * 1024 });
  capture.observe("client_to_agent", update("session-a", "user request", "user-1"));
  await capture.flush();
  assert.equal(ingest.batches[0].messages[0].role, "user");
  assert.equal(ingest.batches[0].messages[0].historyKind, "live");
});
