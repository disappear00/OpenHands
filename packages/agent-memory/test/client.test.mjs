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
  await assert.rejects(
    client.searchConversations({ query: "记忆", sort: "recent" }),
    (error) => {
      assert.equal(error.code, "UNAVAILABLE");
      assert.equal(
        `${error.stack}${JSON.stringify(error)}`.includes(token),
        false,
      );
      return true;
    },
  );
});

test(
  "card chat opening waits for slow creation beyond the ordinary Memory read deadline",
  { timeout: 8000 },
  async (t) => {
    const { createMemoryAdminClient } = await import("../src/client.mjs");
    const identity = {
      profileId: "micho",
      backendId: "local",
      updatedAt: "2026-12-13T12:00:00Z",
    };
    let opens = 0;
    const url = await service(t, (req, res) => {
      if (req.url.endsWith("/healthz"))
        return json(res, { protocolVersion: 1 });
      if (req.url.endsWith("/companion/personality/chat")) {
        opens++;
        setTimeout(
          () =>
            json(res, {
              conversationId: "new-chat",
              profileId: identity.profileId,
              backendId: identity.backendId,
            }),
          2300,
        );
      }
      if (req.url.endsWith("/search/conversations"))
        setTimeout(() => json(res, { hits: [] }), 2300);
    });
    const client = createMemoryAdminClient({
      baseUrl: url,
      token: "synthetic-admin",
    });

    const [result] = await Promise.all([
      client.openMichoCardChat("card-one", identity),
      assert.rejects(
        client.searchConversations({ query: "memory", sort: "recent" }),
        { code: "UNAVAILABLE" },
      ),
    ]);

    assert.equal(result.conversationId, "new-chat");
    assert.equal(opens, 1);
  },
);

test("card chat opening still honors an explicit caller deadline", async (t) => {
  const { createMemoryAdminClient } = await import("../src/client.mjs");
  const url = await service(t, (req, res) => {
    if (req.url.endsWith("/healthz")) json(res, { protocolVersion: 1 });
  });
  const client = createMemoryAdminClient({
    baseUrl: url,
    token: "synthetic-admin",
    timeoutMs: 100,
  });

  await assert.rejects(
    client.openMichoCardChat("card-one", {
      profileId: "micho",
      backendId: "local",
      updatedAt: "2026-12-13T12:00:00Z",
    }),
    { code: "UNAVAILABLE" },
  );
});

test("incompatible protocol is rejected before sending conversation data", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  const received = [];
  const url = await service(t, (req, res) => {
    received.push(req.url);
    json(res, { protocolVersion: 2 });
  });
  await assert.rejects(
    createMemoryClient({ baseUrl: url, token: "reader" }).searchConversations({
      query: "private query",
      sort: "recent",
    }),
    { code: "UNSUPPORTED_SOURCE" },
  );
  assert.deepEqual(received, ["/api/agent-memory/v1/healthz"]);
});

test("search preserves unknown agent identity, source references and Chinese text", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  let request;
  const page = {
    hits: [
      {
        ref: {
          sourceId: "source-a",
          sessionId: "native-session",
          segmentId: "live-segment",
          messageId: "message-1",
          revision: "r1",
        },
        title: "记忆设计",
        agentIdentity: {
          id: "custom-acp",
          name: "Unknown Agent",
          version: null,
          protocolVersion: 1,
        },
        projectId: null,
        sourceTime: null,
        capturedAt: "2026-12-08T12:00:00Z",
        text: "统一记忆不依赖品牌插件。",
        branchStatus: "active",
        truncated: false,
      },
    ],
    nextCursor: null,
    truncated: false,
  };
  const url = await service(t, async (req, res) => {
    if (req.url.endsWith("/healthz")) return json(res, { protocolVersion: 1 });
    let body = "";
    for await (const chunk of req) body += chunk;
    request = {
      path: req.url,
      authorization: req.headers.authorization,
      body: JSON.parse(body),
    };
    json(res, page);
  });
  const result = await createMemoryClient({
    baseUrl: `${url}/`,
    token: "reader",
  }).searchConversations({
    query: "记忆",
    sort: "recent",
    sourceId: "source-a",
  });
  assert.equal(result.hits[0].text, "统一记忆不依赖品牌插件。");
  assert.equal(result.hits[0].ref.segmentId, "live-segment");
  assert.equal(result.hits[0].agentIdentity.id, "custom-acp");
  assert.deepEqual(request, {
    path: "/api/agent-memory/v1/conversations/search",
    authorization: "Bearer reader",
    body: { query: "记忆", sort: "recent", sourceId: "source-a" },
  });
});

test("malformed success never becomes a fabricated empty search result", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  const url = await service(t, (req, res) =>
    json(
      res,
      req.url.endsWith("/healthz") ? { protocolVersion: 1 } : { hits: "wrong" },
    ),
  );
  await assert.rejects(
    createMemoryClient({ baseUrl: url, token: "reader" }).searchConversations({
      query: "x",
      sort: "recent",
    }),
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
    createMemoryClient({ baseUrl: url, token }).searchConversations({
      query: "x",
      sort: "recent",
    }),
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
  for (const baseUrl of [
    "https://example.com",
    "http://secret@127.0.0.1:18002",
    "http://127.0.0.1:18002/?token=secret",
  ]) {
    assert.throws(() => createMemoryClient({ baseUrl, token: "reader" }), {
      code: "VALIDATION",
    });
  }
});

test("excerpt request carries the segment and revision required to prevent cross-replay mixing", async (t) => {
  const { createMemoryClient } = await import("../src/client.mjs");
  const ref = {
    sourceId: "source-a",
    sessionId: "session",
    segmentId: "replay-2",
    messageId: "message",
    revision: "r2",
  };
  let sent;
  const url = await service(t, async (req, res) => {
    if (req.url.endsWith("/healthz")) return json(res, { protocolVersion: 1 });
    let body = "";
    for await (const chunk of req) body += chunk;
    sent = { path: req.url, body: JSON.parse(body) };
    json(res, { messages: [], truncated: false });
  });
  const result = await createMemoryClient({
    baseUrl: url,
    token: "reader",
  }).getExcerpt(ref);
  assert.equal(result.truncated, false);
  assert.deepEqual(sent, {
    path: "/api/agent-memory/v1/conversations/excerpt",
    body: ref,
  });
});
