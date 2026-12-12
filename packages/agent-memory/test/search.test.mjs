import test from "node:test";
import assert from "node:assert/strict";
import {
  memoryFixture,
  sampleSource,
  sampleBatch,
  readerAccess,
} from "./helpers.mjs";

test("Chinese short and trigram queries honor recent ordering and time bounds", async (t) => {
  const { searchConversations } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.ingest(
    "source-a",
    sampleBatch({
      messageId: "old",
      text: "旧的记忆商业化",
      capturedAt: "2026-12-07T12:00:00Z",
    }),
  );
  store.ingest(
    "source-a",
    sampleBatch({
      messageId: "new",
      text: "新的记忆商业化",
      capturedAt: "2026-12-08T12:00:00Z",
    }),
  );
  for (const query of ["记忆", "商业化"]) {
    const result = searchConversations(
      store,
      { query, sort: "recent", from: "2026-12-08T00:00:00Z" },
      readerAccess(),
    );
    assert.deepEqual(
      result.hits.map((hit) => hit.text),
      ["新的记忆商业化"],
    );
    assert.equal(result.hits[0].sourceTime, null);
    assert.equal(result.hits[0].agentIdentity.id, "agent-source-a");
  }
});

test("same-project source and session denial applies to search and original excerpts", async (t) => {
  const { searchConversations, getExcerpt } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setSource(sampleSource("source-b"));
  const forbiddenSource = sampleBatch({ sourceId: "source-b" });
  const forbiddenSession = sampleBatch({ sessionId: "session-private" });
  store.ingest("source-b", forbiddenSource);
  store.ingest("source-a", forbiddenSession);
  store.ingest(
    "source-a",
    sampleBatch({ projectId: "project-b", sessionId: "session-other-project" }),
  );
  store.ingest("source-a", sampleBatch());
  const result = searchConversations(
    store,
    { query: "记忆", sort: "recent" },
    readerAccess(),
  );
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0].ref.sessionId, "session-a");
  assert.throws(
    () =>
      searchConversations(
        store,
        { query: "", sort: "recent", sourceId: "source-b" },
        readerAccess(),
      ),
    { code: "FORBIDDEN" },
  );
  assert.throws(
    () => getExcerpt(store, forbiddenSource.messages[0], readerAccess()),
    { code: "FORBIDDEN" },
  );
  assert.throws(
    () => getExcerpt(store, forbiddenSession.messages[0], readerAccess()),
    { code: "FORBIDDEN" },
  );
});

test("session filters restrict history to the requested conversation", async (t) => {
  const { searchConversations } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.ingest(
    "source-a",
    sampleBatch({ sessionId: "session-a", text: "first session" }),
  );
  store.ingest(
    "source-a",
    sampleBatch({ sessionId: "session-b", text: "second session" }),
  );
  const access = readerAccess();
  access.sessionGrants[0].sessions = { mode: "all" };

  const result = searchConversations(
    store,
    { query: "", sort: "recent", sessionId: "session-b" },
    access,
  );
  assert.deepEqual(
    result.hits.map((hit) => hit.ref.sessionId),
    ["session-b"],
  );
});

test("current source approval cannot be bypassed by an older reader token", async (t) => {
  const { searchConversations } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.ingest("source-a", sampleBatch());
  store.setSource({
    ...sampleSource(),
    approvedSessions: { mode: "selected", sessionIds: [] },
  });
  assert.deepEqual(
    searchConversations(store, { query: "", sort: "recent" }, readerAccess())
      .hits,
    [],
  );
});

test("original excerpts stay inside the requested replay segment", async (t) => {
  const { searchConversations, getExcerpt } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.ingest("source-a", sampleBatch({ text: "live正文" }));
  const replay = sampleBatch({ segmentId: "replay-1", text: "旧回放正文" });
  store.ingest("source-a", replay);
  assert.deepEqual(
    searchConversations(
      store,
      { query: "", sort: "recent" },
      readerAccess(),
    ).hits.map((hit) => hit.text),
    ["live正文"],
  );
  const excerpt = getExcerpt(store, replay.messages[0], readerAccess());
  assert.deepEqual(
    excerpt.messages.map((hit) => hit.text),
    ["旧回放正文"],
  );
  assert.equal(excerpt.messages[0].ref.segmentId, "replay-1");
});

test("pagination is stable and cannot be reused with another filter", async (t) => {
  const { searchConversations } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  for (let i = 1; i <= 3; i++)
    store.ingest(
      "source-a",
      sampleBatch({ messageId: `m${i}`, text: `消息 ${i}` }),
    );
  const first = searchConversations(
    store,
    { query: "", sort: "recent", limit: 1 },
    readerAccess(),
  );
  const second = searchConversations(
    store,
    { query: "", sort: "recent", limit: 1, cursor: first.nextCursor },
    readerAccess(),
  );
  assert.deepEqual(
    [first.hits[0].text, second.hits[0].text],
    ["消息 3", "消息 2"],
  );
  assert.throws(
    () =>
      searchConversations(
        store,
        {
          query: "different",
          sort: "recent",
          limit: 1,
          cursor: first.nextCursor,
        },
        readerAccess(),
      ),
    { code: "VALIDATION" },
  );
});

test("literal FTS syntax and malformed time or cursor do not become query code", async (t) => {
  const { searchConversations } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.ingest("source-a", sampleBatch());
  assert.deepEqual(
    searchConversations(
      store,
      { query: '" OR *', sort: "recent" },
      readerAccess(),
    ).hits,
    [],
  );
  assert.throws(
    () =>
      searchConversations(
        store,
        { query: "", sort: "recent", from: "not a date" },
        readerAccess(),
      ),
    { code: "VALIDATION" },
  );
  assert.throws(
    () =>
      searchConversations(
        store,
        { query: "", sort: "recent", cursor: "not-json" },
        readerAccess(),
      ),
    { code: "VALIDATION" },
  );
});

test("serialized output is bounded and truncation keeps a continuation", async (t) => {
  const { searchConversations } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  for (let i = 0; i < 10; i++)
    store.ingest(
      "source-a",
      sampleBatch({ messageId: `long-${i}`, text: "😀".repeat(3000) }),
    );
  const result = searchConversations(
    store,
    { query: "", sort: "recent" },
    readerAccess(),
  );
  assert.ok([...JSON.stringify(result)].length <= 12000);
  assert.ok(result.hits.every((hit) => [...hit.text].length <= 2000));
  assert.equal(result.truncated, true);
  assert.ok(result.nextCursor);
});

test("agent identity is filtered before page limits even when other agents have newer messages", async (t) => {
  const { searchConversations } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setSource(sampleSource("source-b"));
  store.ingest("source-a", sampleBatch({ text: "目标 Agent 的讨论" }));
  for (let i = 0; i < 15; i++)
    store.ingest(
      "source-b",
      sampleBatch({
        sourceId: "source-b",
        messageId: `newer-${i}`,
        capturedAt: "2026-12-08T13:00:00Z",
      }),
    );
  const access = readerAccess();
  access.sessionGrants.push({
    sourceId: "source-b",
    sessions: { mode: "all" },
  });
  const result = searchConversations(
    store,
    { query: "", sort: "recent", agentIdentityId: "agent-source-a" },
    access,
  );
  assert.deepEqual(
    result.hits.map((hit) => hit.text),
    ["目标 Agent 的讨论"],
  );
});

test("known inactive branches are hidden by default and labeled when explicitly included", async (t) => {
  const { searchConversations } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  const input = sampleBatch({ text: "旧分支方案" });
  input.conversations[0].activeBranchId = "current-branch";
  input.messages[0].branchId = "old-branch";
  store.ingest("source-a", input);
  assert.deepEqual(
    searchConversations(store, { query: "", sort: "recent" }, readerAccess())
      .hits,
    [],
  );
  const included = searchConversations(
    store,
    { query: "", sort: "recent", includeArchivedBranches: true },
    readerAccess(),
  );
  assert.equal(included.hits[0].text, "旧分支方案");
  assert.equal(included.hits[0].branchStatus, "archived");
});

test("retrieval never forwards unknown credential-like agent metadata", async (t) => {
  const { searchConversations } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  const source = sampleSource();
  source.agentIdentity.apiKey = "private-metadata-not-a-fixture-credential";
  store.setSource(source);
  store.ingest("source-a", sampleBatch());
  const result = searchConversations(
    store,
    { query: "", sort: "recent" },
    readerAccess(),
  );
  assert.equal(
    JSON.stringify(result).includes(source.agentIdentity.apiKey),
    false,
  );
});

test("expired pagination is rejected instead of continuing an old retrieval", async (t) => {
  const { searchConversations } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.ingest("source-a", sampleBatch());
  store.ingest("source-a", sampleBatch({ messageId: "second" }));
  const input = { query: "", sort: "recent", limit: 1 };
  const first = searchConversations(store, input, readerAccess());
  const expired = JSON.parse(
    Buffer.from(first.nextCursor, "base64url").toString("utf8"),
  );
  expired.expiresAt = 1;
  assert.throws(
    () =>
      searchConversations(
        store,
        {
          ...input,
          cursor: Buffer.from(JSON.stringify(expired)).toString("base64url"),
        },
        readerAccess(),
      ),
    { code: "VALIDATION" },
  );
});

test("a large first hit is truncated rather than returned as a fabricated empty page", async (t) => {
  const { searchConversations } = await import("../src/search.mjs");
  const { store } = await memoryFixture(t);
  const sourceId = "s".repeat(512);
  const sessionId = "n".repeat(512);
  const batch = sampleBatch({
    sourceId,
    sessionId,
    segmentId: "p".repeat(512),
    messageId: "m".repeat(512),
    text: "😀".repeat(3000),
  });
  batch.messages[0].revision = "r".repeat(512);
  batch.segments[0].kind = "live";
  batch.segments[0].archived = false;
  batch.messages[0].historyKind = "live";
  const config = sampleSource(sourceId);
  config.agentIdentity.id = "a".repeat(512);
  config.agentIdentity.version = "v".repeat(10000);
  store.setSource(config);
  store.ingest(sourceId, batch);
  const access = {
    ...readerAccess(),
    sessionGrants: [{ sourceId, sessions: { mode: "all" } }],
  };
  const result = searchConversations(
    store,
    { query: "", sort: "recent" },
    access,
  );
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0].truncated, true);
  assert.ok([...JSON.stringify(result)].length <= 6000);
});
