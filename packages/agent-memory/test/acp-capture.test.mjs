import test from "node:test";
import assert from "node:assert/strict";
import { createAcpCapture } from "../src/acp/capture.mjs";

function registry() {
  return {
    segment: (sessionId, kind = "live") => ({
      id: `${kind}-${sessionId}`,
      captureEpochId: `${kind}-epoch-${sessionId}`,
      kind,
      archived: kind === "replay",
      startedAt: "2026-12-09T00:00:00Z",
    }),
  };
}
function ingestRecorder() {
  const batches = [];
  return {
    batches,
    async ingest(batch) {
      batches.push(batch);
    },
  };
}
const update = (sessionId, text, messageId = null) => ({
  jsonrpc: "2.0",
  method: "session/update",
  params: {
    sessionId,
    update: {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text },
      ...(messageId ? { messageId } : {}),
    },
  },
});

test("capture assembles visible chunks by message identity without merging repeated utterances", async () => {
  const ingest = ingestRecorder();
  const capture = createAcpCapture({
    sourceId: "source-a",
    sessionRegistry: registry(),
    ingestClient: ingest,
    maxBufferedBytes: 1024 * 1024,
  });
  capture.observe("agent_to_client", update("session-a", "same ", "m1"));
  capture.observe("agent_to_client", update("session-a", "text", "m1"));
  capture.observe("agent_to_client", update("session-a", "same ", "m2"));
  capture.observe("agent_to_client", update("session-a", "text", "m2"));
  await capture.flush();
  assert.deepEqual(
    ingest.batches
      .flatMap((batch) => batch.messages)
      .map((message) => message.text),
    ["same text", "same text"],
  );
  assert.notEqual(
    ingest.batches[0].messages[0].messageId,
    ingest.batches[0].messages[1].messageId,
  );
});

test("tool and thought updates are not captured, while unsupported replay creates an explicit gap", async () => {
  const ingest = ingestRecorder();
  const capture = createAcpCapture({
    sourceId: "source-a",
    sessionRegistry: registry(),
    ingestClient: ingest,
    maxBufferedBytes: 1024 * 1024,
  });
  capture.observe("agent_to_client", {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "session-a",
      update: { sessionUpdate: "tool_call", title: "secret tool" },
    },
  });
  capture.observe("agent_to_client", {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "session-a",
      update: {
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "private thought" },
      },
    },
  });
  capture.observe("agent_to_client", {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "session-a",
      update: { sessionUpdate: "replay_unavailable" },
    },
  });
  await capture.flush();
  assert.deepEqual(
    ingest.batches.flatMap((batch) => batch.messages),
    [],
  );
  assert.equal(
    ingest.batches
      .flatMap((batch) => batch.captureReports)
      .some((report) => report.status === "gap"),
    true,
  );
});

test("capture overflow reports a gap and never stores the oversized text", async () => {
  const ingest = ingestRecorder();
  const capture = createAcpCapture({
    sourceId: "source-a",
    sessionRegistry: registry(),
    ingestClient: ingest,
    maxBufferedBytes: 100,
  });
  capture.observe(
    "agent_to_client",
    update("session-a", "😀".repeat(1000), "large"),
  );
  await capture.flush();
  assert.deepEqual(
    ingest.batches.flatMap((batch) => batch.messages),
    [],
  );
  assert.equal(
    ingest.batches
      .flatMap((batch) => batch.captureReports)
      .some((report) => report.reason === "buffer_overflow"),
    true,
  );
});

test("client-to-agent visible chunks are user messages and retain live provenance", async () => {
  const ingest = ingestRecorder();
  const capture = createAcpCapture({
    sourceId: "source-a",
    sessionRegistry: registry(),
    ingestClient: ingest,
    maxBufferedBytes: 1024 * 1024,
  });
  capture.observe(
    "client_to_agent",
    update("session-a", "user request", "user-1"),
  );
  await capture.flush();
  assert.equal(ingest.batches[0].messages[0].role, "user");
  assert.equal(ingest.batches[0].messages[0].historyKind, "live");
});

test("actual ACP prompts capture one complete user utterance without tool or image contents", async () => {
  const ingest = ingestRecorder();
  const capture = createAcpCapture({
    sourceId: "source-a",
    sessionRegistry: registry(),
    ingestClient: ingest,
  });
  capture.observe("client_to_agent", {
    jsonrpc: "2.0",
    id: 1,
    method: "session/prompt",
    params: {
      sessionId: "session-a",
      prompt: [
        { type: "text", text: "这件事让我" },
        { type: "image", data: "private-image-data", mimeType: "image/png" },
        { type: "text", text: "有点挫败" },
      ],
    },
  });
  capture.observe(
    "agent_to_client",
    update("session-a", "还没有说完", "reply"),
  );
  await capture.flush();

  const messages = ingest.batches.flatMap((batch) => batch.messages);
  assert.deepEqual(
    messages.map((item) => [item.role, item.completion]),
    [
      ["user", "complete"],
      ["assistant", "incomplete"],
    ],
  );
  assert.equal(messages[0].text, "这件事让我\n有点挫败");
  assert.equal(messages[0].ingestionMode, "live");
  assert.equal(JSON.stringify(messages).includes("private-image-data"), false);
});

test("failed capture flush retains the original user identity for a retry", async () => {
  const recorder = ingestRecorder();
  let unavailable = true;
  const capture = createAcpCapture({
    sourceId: "source-a",
    sessionRegistry: registry(),
    ingestClient: {
      async ingest(batch) {
        if (unavailable) throw new Error("offline");
        return recorder.ingest(batch);
      },
    },
  });
  capture.observe("client_to_agent", {
    jsonrpc: "2.0",
    id: 1,
    method: "session/prompt",
    params: {
      sessionId: "session-a",
      prompt: [{ type: "text", text: "重复的表达" }],
    },
  });
  await assert.rejects(capture.flush());
  unavailable = false;
  await capture.flush();
  await capture.flush();
  assert.equal(recorder.batches.flatMap((batch) => batch.messages).length, 1);
});
