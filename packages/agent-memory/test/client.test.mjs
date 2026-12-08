import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";

async function service(t, handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function json(res, body, status = 200) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

test("deadline aborts an unresponsive request without leaking credentials", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  const token = "test-secret-not-for-logs";
  const url = await service(t, (req, res) => {
    if (req.url.endsWith("/healthz")) json(res, { protocolVersion: 1 });
  });
  const client = createMemoryClient({ baseUrl: url, token, timeoutMs: 100 });
  await assert.rejects(client.searchConversations({ query: "记忆", sort: "recent" }), (error) => {
    assert.equal(error.code, "UNAVAILABLE");
    assert.equal(`${error.stack}${JSON.stringify(error)}`.includes(token), false);
    return true;
  });
});

test("incompatible protocol is rejected before sending conversation data", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  const received = [];
  const url = await service(t, (req, res) => {
    received.push(req.url);
    json(res, { protocolVersion: 2 });
  });
  await assert.rejects(
    createMemoryClient({ baseUrl: url, token: "reader" }).searchConversations({ query: "private query", sort: "recent" }),
    { code: "UNSUPPORTED_SOURCE" },
  );
  assert.deepEqual(received, ["/api/agent-memory/v1/healthz"]);
});

test("search preserves unknown agent identity, source references and Chinese text", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  let request;
  const page = {
    hits: [{
      ref: { sourceId: "source-a", sessionId: "native-session", segmentId: "live-segment", messageId: "message-1", revision: "r1" },
      title: "记忆设计",
      agentIdentity: { id: "custom-acp", name: "Unknown Agent", version: null, protocolVersion: 1 },
      projectId: null, sourceTime: null, capturedAt: "2026-12-08T12:00:00Z",
      text: "统一记忆不依赖品牌插件。", branchStatus: "active", truncated: false,
    }],
    nextCursor: null, truncated: false,
  };
  const url = await service(t, async (req, res) => {
    if (req.url.endsWith("/healthz")) return json(res, { protocolVersion: 1 });
    let body = "";
    for await (const chunk of req) body += chunk;
    request = { path: req.url, authorization: req.headers.authorization, body: JSON.parse(body) };
    json(res, page);
  });
  const result = await createMemoryClient({ baseUrl: `${url}/`, token: "reader" })
    .searchConversations({ query: "记忆", sort: "recent", sourceId: "source-a" });
  assert.equal(result.hits[0].text, "统一记忆不依赖品牌插件。");
  assert.equal(result.hits[0].ref.segmentId, "live-segment");
  assert.equal(result.hits[0].agentIdentity.id, "custom-acp");
  assert.deepEqual(request, {
    path: "/api/agent-memory/v1/conversations/search", authorization: "Bearer reader",
    body: { query: "记忆", sort: "recent", sourceId: "source-a" },
  });
});

test("malformed success never becomes a fabricated empty search result", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  const url = await service(t, (req, res) => json(res,
    req.url.endsWith("/healthz") ? { protocolVersion: 1 } : { hits: "wrong" }));
  await assert.rejects(
    createMemoryClient({ baseUrl: url, token: "reader" }).searchConversations({ query: "x", sort: "recent" }),
    { code: "VALIDATION" },
  );
});

test("server denial retains status but does not echo a sensitive response body", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  const token = "test-secret-never-echo";
  const url = await service(t, (req, res) => {
    if (req.url.endsWith("/healthz")) return json(res, { protocolVersion: 1 });
    json(res, { error: { code: "FORBIDDEN", message: token } }, 403);
  });
  await assert.rejects(
    createMemoryClient({ baseUrl: url, token }).searchConversations({ query: "x", sort: "recent" }),
    (error) => {
      assert.equal(error.code, "FORBIDDEN");
      assert.equal(error.status, 403);
      assert.equal(error.message.includes(token), false);
      return true;
    },
  );
});

test("remote or credential-bearing endpoints are refused before any request", async () => {
  const { createMemoryClient } = await import("../src/client.mjs");
  for (const baseUrl of ["https://example.com", "http://secret@127.0.0.1:18002", "http://127.0.0.1:18002/?token=secret"]) {
    assert.throws(() => createMemoryClient({ baseUrl, token: "reader" }), { code: "VALIDATION" });
  }
});

test("excerpt request carries the segment and revision required to prevent cross-replay mixing", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  const ref = { sourceId: "source-a", sessionId: "session", segmentId: "replay-2", messageId: "message", revision: "r2" };
  let sent;
  const url = await service(t, async (req, res) => {
    if (req.url.endsWith("/healthz")) return json(res, { protocolVersion: 1 });
    let body = "";
    for await (const chunk of req) body += chunk;
    sent = { path: req.url, body: JSON.parse(body) };
    json(res, { messages: [], truncated: false });
  });
  const result = await createMemoryClient({ baseUrl: url, token: "reader" }).getExcerpt(ref);
  assert.equal(result.truncated, false);
  assert.deepEqual(sent, { path: "/api/agent-memory/v1/conversations/excerpt", body: ref });
});

test("memory lookup sends the explicit project scope", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  let sent;
  const url = await service(t, async (req, res) => {
    if (req.url.endsWith("/healthz")) return json(res, { protocolVersion: 1 });
    let body = "";
    for await (const chunk of req) body += chunk;
    sent = { path: req.url, body: JSON.parse(body) };
    json(res, []);
  });
  const result = await createMemoryClient({ baseUrl: url, token: "reader" })
    .searchMemory({ kind: "project", projectId: "project-a" }, "约束");
  assert.deepEqual(result, []);
  assert.deepEqual(sent, { path: "/api/agent-memory/v1/memories/search", body: { scope: { kind: "project", projectId: "project-a" }, query: "约束" } });
});

test("memory proposal uses the candidate endpoint and preserves evidence", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  const proposal = {
    scope: { kind: "personal" }, category: "preference", text: "默认中文回答",
    sourceRefs: [{ sourceId: "source-a", sessionId: "session", segmentId: "live", messageId: "m1", revision: "r1" }],
  };
  let sent;
  const url = await service(t, async (req, res) => {
    if (req.url.endsWith("/healthz")) return json(res, { protocolVersion: 1 });
    let body = "";
    for await (const chunk of req) body += chunk;
    sent = { path: req.url, body: JSON.parse(body) };
    json(res, { ...proposal, id: "candidate-1", status: "candidate", revision: "r1", createdAt: "2026-12-08T12:00:00Z", updatedAt: "2026-12-08T12:00:00Z", supersedesId: null, authorship: "agent" });
  });
  const result = await createMemoryClient({ baseUrl: url, token: "reader" }).proposeMemory(proposal);
  assert.equal(result.status, "candidate");
  assert.deepEqual(result.sourceRefs, proposal.sourceRefs);
  assert.deepEqual(sent, { path: "/api/agent-memory/v1/memories/proposals", body: proposal });
});

test("memory responses with unknown authorship are rejected rather than treated as user-confirmed facts", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  const url = await service(t, (req, res) => {
    if (req.url.endsWith("/healthz")) return json(res, { protocolVersion: 1 });
    json(res, [{ id: "record", scope: { kind: "personal" }, category: "preference", text: "unverified fact", status: "confirmed", revision: "r1", sourceRefs: [], createdAt: "2026-12-08T12:00:00Z", updatedAt: "2026-12-08T12:00:00Z", supersedesId: null, authorship: "unknown" }]);
  });
  await assert.rejects(createMemoryClient({ baseUrl: url, token: "reader" }).searchMemory({ kind: "personal" }, ""), { code: "VALIDATION" });
});
