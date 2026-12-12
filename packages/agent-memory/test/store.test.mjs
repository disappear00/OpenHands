import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

function source(id = "source-a") {
  return {
    id,
    agentIdentity: {
      id: `agent-${id}`,
      name: "Unknown ACP Agent",
      version: null,
      protocolVersion: 1,
    },
    connectionId: `connection-${id}`,
    kind: "acp_relay",
    enabled: true,
    approvedSessions: { mode: "all" },
    allowedProjects: [],
    allowPersonal: true,
    approvedRoots: [],
  };
}

function batch(
  sourceId = "source-a",
  segmentId = "live",
  text = "讨论商业化与统一记忆",
) {
  return {
    conversations: [
      {
        sourceId,
        sessionId: "same-native-id",
        title: "设计讨论",
        projectId: null,
        scopeMapping: "personal",
        cwd: "",
        activeBranchId: null,
      },
    ],
    segments: [
      {
        id: segmentId,
        sourceId,
        sessionId: "same-native-id",
        kind: segmentId === "live" ? "live" : "replay",
        captureEpochId: `epoch-${segmentId}`,
        archived: segmentId !== "live",
        startedAt: "2026-12-08T12:00:00Z",
      },
    ],
    messages: [
      {
        sourceId,
        sessionId: "same-native-id",
        segmentId,
        messageId: "same-message-id",
        revision: "r1",
        role: "user",
        text,
        sourceTime: null,
        capturedAt: "2026-12-08T12:00:00Z",
        identityKind: "capture",
        parentMessageId: null,
        branchId: null,
        historyKind: segmentId === "live" ? "live" : "replay",
      },
    ],
    captureReports: [],
    streamId: "stream-1",
    nextCursor: "cursor-1",
  };
}

async function fixture(t) {
  const root = join(tmpdir(), "opencode");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "memory-store-test-"));
  const path = join(directory, "memory.sqlite");
  const { openMemoryStore } = await import("../src/store.mjs");
  const store = openMemoryStore({ databasePath: path });
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { store, path, directory, openMemoryStore };
}

test("same native session and message IDs remain distinct between sources", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source("source-a"));
  store.setSource(source("source-b"));
  assert.equal(store.ingest("source-a", batch("source-a")).inserted, 1);
  assert.equal(
    store.ingest("source-b", batch("source-b", "live", "另一个来源的内容"))
      .inserted,
    1,
  );
  assert.equal(
    store.getMessage(batch("source-a").messages[0]).text,
    "讨论商业化与统一记忆",
  );
  assert.equal(
    store.getMessage(batch("source-b").messages[0]).text,
    "另一个来源的内容",
  );
});

test("duplicate message ingestion is idempotent", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  const result = store.ingest("source-a", batch());
  assert.deepEqual(result, {
    inserted: 0,
    updated: 0,
    skipped: 1,
    acceptedCursor: "cursor-1",
  });
  assert.equal(store.findMessages({ query: "商业化" }).length, 1);
});

test("a late invalid message rolls back earlier writes and the cursor", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  const input = batch();
  input.messages.push({
    ...input.messages[0],
    messageId: "late-invalid",
    segmentId: "missing-segment",
  });
  assert.throws(() => store.ingest("source-a", input), { code: "VALIDATION" });
  assert.equal(store.getMessage(input.messages[0]), null);
  assert.equal(store.getCursor("source-a", "stream-1"), null);
  assert.deepEqual(store.findMessages({ query: "商业化" }), []);
});

test("forgetting a conversation erases text and prevents replay resurrection", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  store.forgetConversation("source-a", "same-native-id");
  assert.equal(store.getMessage(batch().messages[0]), null);
  assert.deepEqual(store.findMessages({ query: "商业化" }), []);
  assert.equal(store.ingest("source-a", batch()).skipped, 1);
  assert.equal(store.getConversation("source-a", "same-native-id"), null);
});

test("separate replay epochs preserve conflicting text without replacing live history", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  store.ingest("source-a", batch("source-a", "replay-1", "旧回放内容"));
  assert.equal(
    store.ingest("source-a", batch("source-a", "replay-1", "旧回放内容"))
      .skipped,
    1,
  );
  store.ingest("source-a", batch("source-a", "replay-2", "另一回放内容"));
  assert.equal(
    store.getMessage(batch().messages[0]).text,
    "讨论商业化与统一记忆",
  );
  assert.equal(
    store.getMessage(batch("source-a", "replay-1").messages[0]).text,
    "旧回放内容",
  );
  assert.equal(
    store.getMessage(batch("source-a", "replay-2").messages[0]).text,
    "另一回放内容",
  );
});

test("capture reports persist exactly once even in empty-message batches", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  const input = batch();
  input.messages = [];
  input.captureReports = [
    {
      id: "gap-1",
      sourceId: "source-a",
      sessionId: "same-native-id",
      segmentId: "live",
      captureEpochId: "epoch-live",
      status: "gap",
      reason: "buffer_overflow",
      occurredAt: "2026-12-08T12:00:00Z",
      lostRefs: [],
      coverageRefs: [],
      coveredReportIds: [],
    },
  ];
  store.ingest("source-a", input);
  store.ingest("source-a", input);
  assert.equal(store.getCaptureReports("source-a").length, 1);
  assert.equal(
    store.getCaptureReports("source-a")[0].reason,
    "buffer_overflow",
  );
});

test("source identity cannot be duplicated and unapproved sessions cannot be ingested", async (t) => {
  const { store } = await fixture(t);
  store.setSource({
    ...source(),
    approvedSessions: { mode: "selected", sessionIds: [] },
  });
  assert.throws(
    () =>
      store.setSource({
        ...source("source-b"),
        connectionId: source().connectionId,
      }),
    { code: "CONFLICT" },
  );
  assert.throws(() => store.ingest("source-a", batch()), { code: "FORBIDDEN" });
  assert.equal(store.getCursor("source-a", "stream-1"), null);
});

test("a message revision replaces searchable text and old revision cannot overwrite it", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  const edited = batch("source-a", "live", "新的数据库决定");
  edited.messages[0].revision = "r2";
  assert.equal(store.ingest("source-a", edited).updated, 1);
  assert.equal(store.getMessage(batch().messages[0]), null);
  assert.deepEqual(store.findMessages({ query: "商业化" }), []);
  assert.equal(store.ingest("source-a", batch()).skipped, 1);
  assert.equal(store.getMessage(edited.messages[0]).text, "新的数据库决定");
});

test("instance locking prevents a second writer and clean close permits reopening and offline backup", async (t) => {
  const { store, path, directory, openMemoryStore } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  assert.throws(() => openMemoryStore({ databasePath: path }), {
    code: "CONFLICT",
  });
  store.close();
  const backup = join(directory, "backup.sqlite");
  await copyFile(path, backup);
  const reopened = openMemoryStore({ databasePath: backup });
  try {
    assert.equal(
      reopened.getMessage(batch().messages[0]).text,
      "讨论商业化与统一记忆",
    );
  } finally {
    reopened.close();
  }
});

test("newer database schemas are rejected without modifying stored data", async (t) => {
  const { store, path, openMemoryStore } = await fixture(t);
  store.close();
  const raw = new DatabaseSync(path);
  raw.exec("PRAGMA user_version=99");
  raw.close();
  assert.throws(() => openMemoryStore({ databasePath: path }), {
    code: "UNSUPPORTED_SOURCE",
  });
  const inspect = new DatabaseSync(path);
  assert.equal(inspect.prepare("PRAGMA user_version").get().user_version, 99);
  inspect.close();
});

test("reusing a revision with different text is rejected without changing history", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  assert.throws(
    () => store.ingest("source-a", batch("source-a", "live", "不同的正文")),
    { code: "CONFLICT" },
  );
  assert.equal(
    store.getMessage(batch().messages[0]).text,
    "讨论商业化与统一记忆",
  );
});

test("one capture epoch cannot be silently rebound to a different segment", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  const input = batch();
  input.messages = [];
  input.segments[0].id = "different-segment";
  assert.throws(() => store.ingest("source-a", input), { code: "CONFLICT" });
});

test("message changes commit once with their messages and keep no copied text", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  store.setSource(source("source-b"));
  const input = batch();
  Object.assign(input.messages[0], {
    ingestionMode: "live",
    completion: "complete",
  });

  store.ingest("source-a", input);
  store.ingest("source-a", input);
  store.ingest("source-b", batch("source-b"));
  const changes = store.listMessageChanges();

  assert.equal(changes.length, 2);
  assert.deepEqual(
    changes.map((change) => change.ref.sourceId),
    ["source-a", "source-b"],
  );
  assert.equal(changes[0].changeKind, "inserted");
  assert.equal(changes[0].ingestionMode, "live");
  assert.equal(changes[0].completion, "complete");
  assert.equal(changes[1].ingestionMode, "unknown");
  assert.equal(changes[1].completion, "unknown");
  assert.equal(JSON.stringify(changes).includes(input.messages[0].text), false);
  assert.deepEqual(
    store
      .listMessageChanges({ after: changes[0].id })
      .map((change) => change.id),
    [changes[1].id],
  );
});

test("failed batches roll back message changes as well as messages and cursors", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  const input = batch();
  input.messages.push({
    ...input.messages[0],
    messageId: "invalid",
    segmentId: "missing-segment",
    completion: "pretend-complete",
  });

  assert.throws(() => store.ingest("source-a", input), { code: "VALIDATION" });

  assert.equal(store.getMessage(input.messages[0]), null);
  assert.deepEqual(store.listMessageChanges(), []);
  assert.equal(store.getCursor("source-a", "stream-1"), null);
});

test("updates and deletions retain exact references without reviving deleted messages", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  const edited = batch();
  Object.assign(edited.messages[0], { revision: "r2", text: "修正后的表达" });
  store.ingest("source-a", edited);
  store.forgetConversation("source-a", "same-native-id");
  store.forgetConversation("source-a", "same-native-id");
  store.ingest("source-a", batch());

  const changes = store.listMessageChanges();
  assert.deepEqual(
    changes.map((change) => [change.changeKind, change.ref.revision]),
    [
      ["inserted", "r1"],
      ["updated", "r2"],
      ["deleted", "r2"],
    ],
  );
  assert.equal(store.getMessage(changes[2].ref), null);
  assert.equal(JSON.stringify(changes).includes("修正后的表达"), false);
});

test("consumer leases survive restart and stale acknowledgements cannot finish a reclaimed change", async (t) => {
  const { store, path, openMemoryStore } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  const [first] = store.claimMessageChanges({
    consumerId: "micho-v1",
    now: 1000,
    leaseMs: 100,
    limit: 1,
  });
  assert.equal(
    store.claimMessageChanges({
      consumerId: "micho-v1",
      now: 1050,
      leaseMs: 100,
    }).length,
    0,
  );
  store.close();
  const reopened = openMemoryStore({ databasePath: path });

  const [retry] = reopened.claimMessageChanges({
    consumerId: "micho-v1",
    now: 1100,
    leaseMs: 100,
  });
  assert.equal(retry.change.id, first.change.id);
  assert.equal(retry.attempt, 2);
  assert.notEqual(retry.leaseId, first.leaseId);
  assert.throws(
    () =>
      reopened.finishMessageChange({
        consumerId: "micho-v1",
        changeId: first.change.id,
        leaseId: first.leaseId,
        status: "done",
      }),
    { code: "CONFLICT" },
  );
  reopened.finishMessageChange({
    consumerId: "micho-v1",
    changeId: retry.change.id,
    leaseId: retry.leaseId,
    status: "done",
  });
  assert.deepEqual(
    reopened.claimMessageChanges({
      consumerId: "micho-v1",
      now: 2000,
      leaseMs: 100,
    }),
    [],
  );
  assert.equal(
    reopened.claimMessageChanges({
      consumerId: "another-consumer",
      now: 2000,
      leaseMs: 100,
    }).length,
    0,
  );
  reopened.close();
});

test("failed message changes retry with bounded delay and stop after the configured attempts", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  let [job] = store.claimMessageChanges({
    consumerId: "micho-v1",
    now: 1000,
    leaseMs: 100,
  });
  assert.equal(
    store.finishMessageChange({
      consumerId: "micho-v1",
      changeId: job.change.id,
      leaseId: job.leaseId,
      status: "failed",
      now: 1000,
      retryAfterMs: 50,
      maxAttempts: 2,
    }),
    "pending",
  );
  assert.equal(
    store.claimMessageChanges({ consumerId: "micho-v1", now: 1049 }).length,
    0,
  );
  [job] = store.claimMessageChanges({
    consumerId: "micho-v1",
    now: 1050,
    leaseMs: 100,
  });
  assert.equal(job.attempt, 2);
  assert.equal(
    store.finishMessageChange({
      consumerId: "micho-v1",
      changeId: job.change.id,
      leaseId: job.leaseId,
      status: "failed",
      now: 1050,
      retryAfterMs: 50,
      maxAttempts: 2,
    }),
    "failed",
  );
  assert.equal(
    store.claimMessageChanges({ consumerId: "micho-v1", now: 2000 }).length,
    0,
  );
});
