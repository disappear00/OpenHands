import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

function source(id = "source-a") {
  return {
    id, agentIdentity: { id: `agent-${id}`, name: "Unknown ACP Agent", version: null, protocolVersion: 1 },
    connectionId: `connection-${id}`, kind: "acp_relay", enabled: true,
    approvedSessions: { mode: "all" }, allowedProjects: [], allowPersonal: true, approvedRoots: [],
  };
}

function batch(sourceId = "source-a", segmentId = "live", text = "讨论商业化与统一记忆") {
  return {
    conversations: [{ sourceId, sessionId: "same-native-id", title: "设计讨论", projectId: null, scopeMapping: "personal", cwd: "", activeBranchId: null }],
    segments: [{ id: segmentId, sourceId, sessionId: "same-native-id", kind: segmentId === "live" ? "live" : "replay", captureEpochId: `epoch-${segmentId}`, archived: segmentId !== "live", startedAt: "2026-12-08T12:00:00Z" }],
    messages: [{ sourceId, sessionId: "same-native-id", segmentId, messageId: "same-message-id", revision: "r1", role: "user", text, sourceTime: null, capturedAt: "2026-12-08T12:00:00Z", identityKind: "capture", parentMessageId: null, branchId: null, historyKind: segmentId === "live" ? "live" : "replay" }],
    captureReports: [], streamId: "stream-1", nextCursor: "cursor-1",
  };
}

async function fixture(t) {
  const root = join(tmpdir(), "opencode");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "memory-store-test-"));
  const path = join(directory, "memory.sqlite");
  const { openMemoryStore } = await import("../src/store.mjs");
  const store = openMemoryStore({ databasePath: path });
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  return { store, path, directory, openMemoryStore };
}

test("same native session and message IDs remain distinct between sources", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source("source-a"));
  store.setSource(source("source-b"));
  assert.equal(store.ingest("source-a", batch("source-a")).inserted, 1);
  assert.equal(store.ingest("source-b", batch("source-b", "live", "另一个来源的内容")).inserted, 1);
  assert.equal(store.getMessage(batch("source-a").messages[0]).text, "讨论商业化与统一记忆");
  assert.equal(store.getMessage(batch("source-b").messages[0]).text, "另一个来源的内容");
});

test("duplicate message ingestion is idempotent", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  const result = store.ingest("source-a", batch());
  assert.deepEqual(result, { inserted: 0, updated: 0, skipped: 1, acceptedCursor: "cursor-1" });
  assert.equal(store.findMessages({ query: "商业化" }).length, 1);
});

test("a late invalid message rolls back earlier writes and the cursor", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  const input = batch();
  input.messages.push({ ...input.messages[0], messageId: "late-invalid", segmentId: "missing-segment" });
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
  assert.equal(store.ingest("source-a", batch("source-a", "replay-1", "旧回放内容")).skipped, 1);
  store.ingest("source-a", batch("source-a", "replay-2", "另一回放内容"));
  assert.equal(store.getMessage(batch().messages[0]).text, "讨论商业化与统一记忆");
  assert.equal(store.getMessage(batch("source-a", "replay-1").messages[0]).text, "旧回放内容");
  assert.equal(store.getMessage(batch("source-a", "replay-2").messages[0]).text, "另一回放内容");
});

test("capture reports persist exactly once even in empty-message batches", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  const input = batch();
  input.messages = [];
  input.captureReports = [{ id: "gap-1", sourceId: "source-a", sessionId: "same-native-id", segmentId: "live", captureEpochId: "epoch-live", status: "gap", reason: "buffer_overflow", occurredAt: "2026-12-08T12:00:00Z", lostRefs: [], coverageRefs: [], coveredReportIds: [] }];
  store.ingest("source-a", input);
  store.ingest("source-a", input);
  assert.equal(store.getCaptureReports("source-a").length, 1);
  assert.equal(store.getCaptureReports("source-a")[0].reason, "buffer_overflow");
});

test("source identity cannot be duplicated and unapproved sessions cannot be ingested", async (t) => {
  const { store } = await fixture(t);
  store.setSource({ ...source(), approvedSessions: { mode: "selected", sessionIds: [] } });
  assert.throws(() => store.setSource({ ...source("source-b"), connectionId: source().connectionId }), { code: "CONFLICT" });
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
  assert.throws(() => openMemoryStore({ databasePath: path }), { code: "CONFLICT" });
  store.close();
  const backup = join(directory, "backup.sqlite");
  await copyFile(path, backup);
  const reopened = openMemoryStore({ databasePath: backup });
  try {
    assert.equal(reopened.getMessage(batch().messages[0]).text, "讨论商业化与统一记忆");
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
  assert.throws(() => openMemoryStore({ databasePath: path }), { code: "UNSUPPORTED_SOURCE" });
  const inspect = new DatabaseSync(path);
  assert.equal(inspect.prepare("PRAGMA user_version").get().user_version, 99);
  inspect.close();
});

test("reusing a revision with different text is rejected without changing history", async (t) => {
  const { store } = await fixture(t);
  store.setSource(source());
  store.ingest("source-a", batch());
  assert.throws(() => store.ingest("source-a", batch("source-a", "live", "不同的正文")), { code: "CONFLICT" });
  assert.equal(store.getMessage(batch().messages[0]).text, "讨论商业化与统一记忆");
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
