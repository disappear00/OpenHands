import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { ConversationClient } from "@openhands/typescript-client/clients";
import { createAgentServerClient } from "../src/connectors/agent-server.mjs";
import { memoryFixture, sampleSource, readerAccess } from "./helpers.mjs";
import { isMichoCarePrompt } from "../src/client.mjs";

const message = (
  id,
  text,
  role = "assistant",
  timestamp = "2026-12-08T12:00:00Z",
) => ({
  kind: "MessageEvent",
  id,
  source: role === "user" ? "user" : "agent",
  parent_id: null,
  timestamp,
  llm_message: {
    role,
    content: [{ type: "text", text }],
    reasoning_content: "hidden reasoning",
    thinking_blocks: [],
    tool_calls: null,
  },
  extended_content: [{ type: "text", text: "hidden extended context" }],
});
const conversation = (id, agentKind = "ACPAgent") => ({
  id,
  execution_status: "IDLE",
  confirmation_policy: { kind: "NeverConfirm" },
  activated_knowledge_skills: [],
  agent: { kind: agentKind },
  workspace: { kind: "LocalWorkspace", working_dir: "/approved" },
  persistence_dir: "/artificial",
  title: "Artificial catalog",
  created_at: "2026-12-08T11:00:00Z",
  updated_at: "2026-12-08T12:00:00Z",
  leaf_event_id: null,
});

async function fixture(t, handle) {
  const f = await memoryFixture(t);
  const requests = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    let body;
    if (req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    }
    requests.push({
      path: url.pathname,
      params: Object.fromEntries(url.searchParams),
      key: req.headers["x-session-api-key"],
      body,
    });
    const result = handle(url);
    res.statusCode = result?.status ?? 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(result?.body ?? result));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  f.cleanup(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const client = createAgentServerClient({
    host: `http://127.0.0.1:${server.address().port}`,
    apiKey: "artificial-runtime-key",
  });
  const source = {
    ...sampleSource(),
    kind: "agent_server",
    approvedRoots: ["/approved"],
  };
  f.store.setSource(source);
  return { ...f, client, source, requests };
}

test("published events from unknown ACP and native agents use the same visible-text projection", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, (url) => {
    if (url.pathname.endsWith("/conversations/search"))
      return {
        items: [
          conversation("session-a", "ACPAgent"),
          conversation("native", "Agent"),
        ],
        next_page_id: null,
      };
    return {
      items: [
        message("u1", "用户可见文本", "user", "2026-12-08T11:59:00Z"),
        message("a1", "助手可见文本"),
        message("system", "hidden system", "system"),
        message("tool", "hidden tool", "tool"),
      ],
      next_page_id: null,
    };
  });
  const batch = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
  });
  f.store.ingest(f.source.id, batch);
  assert.deepEqual(
    batch.messages.map((item) => item.text),
    ["用户可见文本", "助手可见文本", "用户可见文本", "助手可见文本"],
  );
  assert.equal(JSON.stringify(batch).includes("hidden"), false);
  assert.equal(
    f.requests.every((request) => request.key === "artificial-runtime-key"),
    true,
  );
});

test("a catalogued conversation returning HTTP 404 at startup does not permanently stop memory collection", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const { startCollectors } = await import("../src/connectors/scheduler.mjs");
  let unavailable = true;
  const f = await fixture(t, (url) => {
    if (url.pathname.endsWith("/conversations/search"))
      return { items: [conversation("session-a")], next_page_id: null };
    if (unavailable) return { status: 404, body: { detail: "Not found" } };
    return {
      items: [message("recovered", "Visible after startup")],
      next_page_id: null,
    };
  });
  t.mock.timers.enable({
    apis: ["Date", "setTimeout"],
    now: Date.parse("2026-12-08T12:01:00Z"),
  });
  const collectors = startCollectors({
    sources: [f.source],
    store: f.store,
    connectors: {
      agent_server: (input) => syncAgentServer({ ...input, client: f.client }),
    },
    intervalMs: 5000,
  });
  f.cleanup(() => collectors.stop());
  const waitFor = async (predicate) => {
    for (let attempt = 0; attempt < 400; attempt++) {
      if (predicate()) return;
      await delay(5);
    }
    assert.fail("HTTP collector did not settle");
  };
  await waitFor(() => collectors.statuses()[0].lastErrorCode !== null);
  assert.equal(f.store.getCursor(f.source.id, "agent-server-reconcile"), null);

  unavailable = false;
  t.mock.timers.tick(30000);
  await waitFor(() => collectors.statuses()[0].lastSyncAt !== null);
  await collectors.stop();

  assert.equal(collectors.statuses()[0].lastErrorCode, null);
  assert.equal(
    f.store.findMessages({ sourceId: f.source.id, sessionId: "session-a" })[0]
      .text,
    "Visible after startup",
  );
});

test("agent identity filtering distinguishes launched profiles on the same physical Agent Server", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const { searchConversations } = await import("../src/search.mjs");
  const f = await fixture(t, (url) => {
    if (url.pathname.endsWith("/conversations/search"))
      return {
        items: [
          {
            ...conversation("session-a"),
            launched_agent_profile: {
              agent_profile_id: "profile-a",
              revision: 1,
            },
          },
          {
            ...conversation("native", "Agent"),
            launched_agent_profile: {
              agent_profile_id: "profile-b",
              revision: 1,
            },
          },
        ],
        next_page_id: null,
      };
    if (url.pathname === "/api/agent-profiles")
      return {
        profiles: [
          {
            id: "profile-a",
            name: "Unbranded Alpha",
            agent_kind: "acp",
            revision: 1,
            llm_profile_ref: null,
            mcp_server_refs: [],
            apiKey: "not-public-profile-metadata",
          },
          {
            id: "profile-b",
            name: "Native Beta",
            agent_kind: "openhands",
            revision: 1,
            llm_profile_ref: "native",
            mcp_server_refs: [],
          },
        ],
        active_agent_profile_id: null,
      };
    const sessionId = url.pathname.split("/").at(-3);
    return {
      items: [message(`event-${sessionId}`, `message ${sessionId}`)],
      next_page_id: null,
    };
  });
  const source = {
    ...f.source,
    scopeMappings: [
      { root: "/approved", scope: { kind: "project", projectId: "project-a" } },
    ],
  };
  f.store.setSource(source);
  const batch = await syncAgentServer({
    source,
    client: f.client,
    cursor: null,
  });
  f.store.ingest("source-a", batch);
  const access = {
    ...readerAccess(),
    sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
  };
  const result = searchConversations(
    f.store,
    { query: "", sort: "recent", agentIdentityId: "profile-a", limit: 1 },
    access,
  );
  assert.deepEqual(
    result.hits.map((hit) => hit.text),
    ["message session-a"],
  );
  assert.equal(result.hits[0].agentIdentity.name, "Unbranded Alpha");
  assert.equal(
    JSON.stringify(batch).includes("not-public-profile-metadata"),
    false,
  );
});

test("overlapping reconciliation captures append-only old conversations without duplicating published identities", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  let appended = false;
  const f = await fixture(t, (url) => {
    if (url.pathname.endsWith("/conversations/search"))
      return { items: [conversation("session-a")], next_page_id: null };
    return {
      items: [
        message("first", "最初文本"),
        ...(appended
          ? [
              message(
                "later",
                "断线期间持久化的文本",
                "assistant",
                "2026-12-08T12:00:03Z",
              ),
            ]
          : []),
      ],
      next_page_id: null,
    };
  });
  const first = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
  });
  f.store.ingest("source-a", first);
  appended = true;
  const second = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: first.nextCursor,
  });
  f.store.ingest("source-a", second);
  f.store.ingest("source-a", second);
  assert.equal(
    f.store.findMessages({ query: "", includeArchivedSegments: true }).length,
    2,
  );
  assert.equal(second.segments[0].id, first.segments[0].id);
});

test("source session and root approval are checked before fetching private event bodies", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? {
          items: [
            conversation("session-a"),
            conversation("private"),
            {
              ...conversation("wrong-root"),
              workspace: { kind: "LocalWorkspace", working_dir: "/denied" },
            },
          ],
          next_page_id: null,
        }
      : { items: [message("a1", "approved text")], next_page_id: null },
  );
  f.source.approvedSessions = {
    mode: "selected",
    sessionIds: ["session-a", "wrong-root"],
  };
  const batch = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
  });
  assert.deepEqual(
    batch.conversations.map((item) => item.sessionId),
    ["session-a"],
  );
  assert.equal(
    f.requests.some(
      (request) =>
        request.path.includes("/private/") ||
        request.path.includes("/wrong-root/"),
    ),
    false,
  );
});

test("workspace-independent capture reconciles older conversations without widening session approval", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const { startCollectors } = await import("../src/connectors/scheduler.mjs");
  const external = (id) => ({
    ...conversation(id),
    workspace: { kind: "LocalWorkspace", working_dir: "/external/news" },
  });
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? {
          items: [external("news"), external("unapproved")],
          next_page_id: null,
        }
      : {
          items: [message("news-message", "Build the HTML news page", "user")],
          next_page_id: null,
        },
  );
  const source = {
    ...f.source,
    approvedSessions: { mode: "selected", sessionIds: ["news"] },
  };
  f.store.setSource(source);
  const initial = await syncAgentServer({
    source,
    client: f.client,
    cursor: null,
    now: () => Date.parse("2026-12-08T10:00:00Z"),
  });
  f.store.ingest(source.id, initial);
  assert.equal(f.store.getConversation(source.id, "news"), null);

  f.store.setSource({ ...source, captureAllWorkspaces: true });
  const collectors = startCollectors({
    sources: [source],
    store: f.store,
    connectors: {
      agent_server: (input) => syncAgentServer({ ...input, client: f.client }),
    },
  });
  f.cleanup(() => collectors.stop());
  const deadline = Date.now() + 2000;
  while (!collectors.statuses()[0].lastSyncAt && Date.now() < deadline)
    await delay(10);
  await collectors.stop();

  const messages = f.store.findMessages({
    sourceId: source.id,
    sessionId: "news",
  });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "Build the HTML news page");
  assert.notEqual(messages[0].ingestionMode, "live");
  assert.equal(f.store.getConversation(source.id, "unapproved"), null);
  assert.ok(f.requests.every(({ path }) => !path.includes("/unapproved/")));
});

test("approved roots include conversation workspaces below the approved directory", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, (url) => {
    if (url.pathname.endsWith("/conversations/search")) {
      return {
        items: [
          {
            ...conversation("session-child"),
            workspace: {
              kind: "LocalWorkspace",
              working_dir: "/approved/session-child",
            },
          },
        ],
        next_page_id: null,
      };
    }
    return {
      items: [message("child-message", "captured child workspace")],
      next_page_id: null,
    };
  });

  const batch = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
  });
  assert.deepEqual(
    batch.conversations.map((item) => item.sessionId),
    ["session-child"],
  );
  assert.deepEqual(
    batch.messages.map((item) => item.text),
    ["captured child workspace"],
  );
});

test("missing stable published identity and pagination cycles fail closed", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const missing = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? { items: [conversation("session-a")], next_page_id: null }
      : {
          items: [{ ...message("a1", "text"), id: undefined }],
          next_page_id: null,
        },
  );
  await assert.rejects(
    syncAgentServer({
      source: missing.source,
      client: missing.client,
      cursor: null,
    }),
    { code: "UNSUPPORTED_SOURCE" },
  );
  const cyclic = await fixture(t, () => ({
    items: [],
    next_page_id: "same-page",
  }));
  await assert.rejects(
    syncAgentServer({
      source: cyclic.source,
      client: cyclic.client,
      cursor: null,
    }),
    { code: "UNSUPPORTED_SOURCE" },
  );
});

test("remote source and revoked runtime credentials never produce a fabricated empty batch", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, () => ({
    status: 401,
    body: { detail: "artificial-secret-error-body" },
  }));
  await assert.rejects(
    syncAgentServer({ source: f.source, client: f.client, cursor: null }),
    (error) =>
      error.code === "UNAUTHORIZED" &&
      !error.message.includes("artificial-secret"),
  );
  const remote = new ConversationClient({
    host: "https://remote.invalid",
    timeout: 2000,
  });
  await assert.rejects(
    syncAgentServer({ source: f.source, client: remote, cursor: null }),
    { code: "UNSUPPORTED_SOURCE" },
  );
});

test("old event revisions cannot overwrite a published visible-message edit", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const original = message("a1", "original visible text");
  let edited = true;
  const f = await fixture(t, (url) => {
    if (url.pathname.endsWith("/conversations/search"))
      return { items: [conversation("session-a")], next_page_id: null };
    if (url.pathname.endsWith("/events/a1")) return original;
    return {
      items: [
        original,
        ...(edited
          ? [
              {
                kind: "MessageEditEvent",
                id: "edit-1",
                target_event_id: "a1",
                text: "corrected visible text",
                timestamp: "2026-12-08T12:00:01Z",
                source: "agent",
                parent_id: "a1",
              },
            ]
          : []),
      ],
      next_page_id: null,
    };
  });
  const first = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
    scopeForConversation: () => ({ kind: "project", projectId: "project-a" }),
  });
  f.store.ingest("source-a", first);
  edited = false;
  f.store.ingest(
    "source-a",
    await syncAgentServer({
      source: f.source,
      client: f.client,
      cursor: first.nextCursor,
      scopeForConversation: () => ({ kind: "project", projectId: "project-a" }),
    }),
  );
  assert.deepEqual(
    f.store.findMessages().map((item) => item.text),
    ["corrected visible text"],
  );
  assert.equal(f.store.findMessages()[0].revision, "edit-1");
});

test("new persisted messages are captured while older native pages are still backfilling", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const events = Array.from({ length: 80 }, (_, i) =>
    message(
      `m${i}`,
      `history ${i}`,
      "assistant",
      new Date(Date.parse("2026-12-08T11:00:00Z") + i * 1000).toISOString(),
    ),
  );
  const f = await fixture(t, (url) => {
    if (url.pathname.endsWith("/conversations/search"))
      return { items: [conversation("session-a")], next_page_id: null };
    const filtered = events
      .filter(
        (event) =>
          !url.searchParams.has("timestamp__gte") ||
          event.timestamp >= url.searchParams.get("timestamp__gte"),
      )
      .toSorted((a, b) => b.timestamp.localeCompare(a.timestamp));
    const offset = url.searchParams.has("page_id")
      ? filtered.findIndex(
          (event) => event.id === url.searchParams.get("page_id"),
        ) + 1
      : 0;
    const limit = Number(url.searchParams.get("limit"));
    const items = filtered.slice(offset, offset + limit);
    return {
      items,
      next_page_id: offset + limit < filtered.length ? items.at(-1).id : null,
    };
  });
  let cursor = null;
  const sync = async () => {
    const batch = await syncAgentServer({
      source: f.source,
      client: f.client,
      cursor,
    });
    assert.ok(batch.messages.length <= 100);
    f.store.ingest("source-a", batch);
    cursor = batch.nextCursor;
    return batch;
  };
  assert.equal((await sync()).syncState, "syncing");
  events.push(
    message(
      "new",
      "new while backfilling",
      "assistant",
      "2026-12-08T12:01:00Z",
    ),
  );
  await sync();
  assert.equal(f.store.findMessages({ query: "new while" }).length, 1);
  await sync();
  assert.equal(f.store.findMessages({ limit: 100 }).length, 81);
});

test("explicit scope mapping cannot expand the source project authorization", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? { items: [conversation("session-a")], next_page_id: null }
      : { items: [message("a1", "approved")], next_page_id: null },
  );
  await assert.rejects(
    syncAgentServer({
      source: f.source,
      client: f.client,
      cursor: null,
      scopeForConversation: () => ({
        kind: "project",
        projectId: "unapproved-project",
      }),
    }),
    { code: "FORBIDDEN" },
  );
  assert.equal(
    f.requests.some((request) => request.path.includes("/events/")),
    false,
  );
});

test("persisted root-to-scope configuration is reused without browser state or a heuristic mapper", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? { items: [conversation("session-a")], next_page_id: null }
      : {
          items: [message("a1", "approved project memory")],
          next_page_id: null,
        },
  );
  f.store.setSource({
    ...f.source,
    scopeMappings: [
      { root: "/approved", scope: { kind: "project", projectId: "project-a" } },
    ],
  });
  const batch = await syncAgentServer({
    source: f.store.getSource("source-a"),
    client: f.client,
    cursor: null,
  });
  assert.equal(batch.conversations[0].scopeMapping, "project");
  assert.equal(batch.conversations[0].projectId, "project-a");
});

test("collector refuses unbounded typed clients rather than claiming a two-second cancellation drain", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, () => ({ items: [], next_page_id: null }));
  const unbounded = new ConversationClient({ host: f.client.host });
  await assert.rejects(
    syncAgentServer({ source: f.source, client: unbounded, cursor: null }),
    { code: "UNSUPPORTED_SOURCE" },
  );
});

test("published FinishAction captures only the final user-facing answer, never tool arguments or thoughts", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const finish = {
    kind: "ActionEvent",
    id: "finish-1",
    source: "agent",
    timestamp: "2026-12-08T12:00:00Z",
    parent_id: null,
    action: { kind: "FinishAction", message: "用户最终答案" },
    llm_response_id: "response",
    tool_name: "finish",
    tool_call_id: "tool-1",
    tool_call: {
      id: "tool-1",
      name: "finish",
      arguments: "hidden raw arguments",
    },
    thought: [{ type: "text", text: "hidden thought" }],
    reasoning_content: "hidden reasoning",
  };
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? { items: [conversation("session-a", "Agent")], next_page_id: null }
      : {
          items: [
            finish,
            {
              ...finish,
              id: "other-tool",
              action: { kind: "TerminalAction", command: "hidden command" },
            },
            {
              kind: "ObservationEvent",
              id: "observation",
              observation: {
                kind: "FinishObservation",
                content: [{ type: "text", text: "hidden observation" }],
              },
            },
          ],
          next_page_id: null,
        },
  );
  const batch = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
  });
  assert.deepEqual(
    batch.messages.map((item) => item.text),
    ["用户最终答案"],
  );
  assert.equal(batch.messages[0].messageId, "finish-1");
  assert.equal(JSON.stringify(batch).includes("hidden"), false);
});

test("external assistant text remains searchable without completing a turn or replacing the main answer", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  let live = false;
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? {
          items: [
            {
              ...conversation("session-a", "Agent"),
              execution_status: "finished",
            },
          ],
          next_page_id: null,
        }
      : {
          items: live
            ? [
                message(
                  "main-answer",
                  "The real main answer.",
                  "assistant",
                  "2026-12-08T12:00:00Z",
                ),
                {
                  ...message(
                    "external",
                    "啧，我看着呢。",
                    "assistant",
                    "2026-12-08T12:00:01Z",
                  ),
                  sender: "external-assistant:external",
                },
              ]
            : [
                message(
                  "warmup",
                  "A previous user turn.",
                  "user",
                  "2026-12-08T11:59:00Z",
                ),
              ],
          next_page_id: null,
        },
  );
  const initial = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
  });
  live = true;
  const batch = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: initial.nextCursor,
  });
  f.store.ingest(f.source.id, batch);
  assert.equal(
    batch.messages.find((item) => item.messageId === "main-answer")
      .turnComplete,
    true,
  );
  const external = f.store.findMessages({ messageId: "external" })[0];
  assert.equal(external.text, "啧，我看着呢。");
  assert.equal(external.turnComplete, false);
});

test("missing required visible message content is unsupported rather than silently complete", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? { items: [conversation("session-a")], next_page_id: null }
      : {
          items: [{ ...message("a1", "text"), llm_message: null }],
          next_page_id: null,
        },
  );
  await assert.rejects(
    syncAgentServer({ source: f.source, client: f.client, cursor: null }),
    { code: "UNSUPPORTED_SOURCE" },
  );
});

test("timezone-less source timestamps remain unknown rather than acquiring the collector timezone", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? { items: [conversation("session-a")], next_page_id: null }
      : {
          items: [message("a1", "text", "assistant", "2026-12-08T12:00:00")],
          next_page_id: null,
        },
  );
  const batch = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
  });
  assert.equal(batch.messages[0].sourceTime, null);
});

test("an explicitly configured source timezone enables live care without treating its initial history as new", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const { createEmotionWorker } =
    await import("../src/emotional/companion.mjs");
  let later = false;
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? { items: [conversation("session-a")], next_page_id: null }
      : {
          items: later
            ? [
                message(
                  "new",
                  "我最近很焦虑",
                  "user",
                  "2026-12-08T12:00:05.123456",
                ),
                message(
                  "backfill",
                  "过去很焦虑",
                  "user",
                  "2026-12-08T11:00:00",
                ),
                message("unknown", "时间未知的焦虑", "user", "invalid"),
              ]
            : [message("initial", "以前很焦虑", "user", "2026-12-08T12:00:00")],
          next_page_id: null,
        },
  );
  const source = { ...f.source, eventTimeZone: "Asia/Shanghai" };
  f.store.setSource(source);
  f.store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  const first = await syncAgentServer({
    source,
    client: f.client,
    cursor: null,
  });
  assert.equal(first.messages[0].sourceTime, "2026-12-08T04:00:00.000Z");
  assert.equal(first.messages[0].ingestionMode, "initial_sync");
  f.store.ingest(source.id, first);
  const worker = createEmotionWorker({ store: f.store });
  assert.equal((await worker.processOne()).status, "ignored");
  later = true;
  const next = await syncAgentServer({
    source,
    client: f.client,
    cursor: first.nextCursor,
  });
  assert.equal(
    f.requests.filter((request) => request.path.includes("/events/")).at(-1)
      .params.timestamp__gte,
    "2026-12-08T11:59:59.000",
  );
  assert.equal(
    next.messages.find((item) => item.messageId === "new").ingestionMode,
    "live",
  );
  assert.equal(
    next.messages.find((item) => item.messageId === "backfill").ingestionMode,
    "backfill",
  );
  assert.equal(
    next.messages.find((item) => item.messageId === "unknown").ingestionMode,
    "unknown",
  );
  f.store.ingest(source.id, next);
  for (let i = 0; i < 3; i++) await worker.processOne();
  assert.equal(f.store.listEmotionObservations().length, 1);
  assert.equal(f.store.listCareIntents().length, 1);
  const { createCareDispatcher } =
    await import("../src/emotional/dispatcher.mjs");
  f.store.setMichoSession({
    conversationId: "synthetic-micho",
    profileId: "synthetic-profile",
    backendId: null,
    updatedAt: new Date().toISOString(),
  });
  const dispatcher = createCareDispatcher({ store: f.store, client: f.client });
  assert.equal((await dispatcher.processOne()).status, "dispatched");
  const sent = f.requests.find(
    (request) => request.path === "/api/conversations/synthetic-micho/events",
  ).body;
  assert.equal(sent.role, "user");
  assert.equal(sent.run, true);
  assert.equal(isMichoCarePrompt(sent.content[0].text), true);
  assert.equal(
    f.requests.filter(
      (request) => request.path === "/api/conversations/synthetic-micho/events",
    ).length,
    1,
  );
  assert.equal(
    (
      await createCareDispatcher({
        store: f.store,
        client: f.client,
      }).processOne()
    ).status,
    "idle",
  );
  assert.equal(
    f.requests.filter(
      (request) => request.path === "/api/conversations/synthetic-micho/events",
    ).length,
    1,
  );
});

test("an explicit source zone does not change timezone-aware query semantics", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? { items: [conversation("session-a")], next_page_id: null }
      : {
          items: [
            message("aware", "synthetic", "user", "2026-12-08T12:00:00Z"),
          ],
          next_page_id: null,
        },
  );
  const source = { ...f.source, eventTimeZone: "Asia/Shanghai" };
  const first = await syncAgentServer({
    source,
    client: f.client,
    cursor: null,
  });
  await syncAgentServer({ source, client: f.client, cursor: first.nextCursor });
  assert.equal(
    f.requests.filter((request) => request.path.includes("/events/")).at(-1)
      .params.timestamp__gte,
    "2026-12-08T11:59:59.000Z",
  );
});

test("ambiguous and nonexistent source wall-clock times stay unknown", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  for (const timestamp of ["2026-11-01T01:30:00", "2026-03-08T02:30:00"]) {
    const f = await fixture(t, (url) =>
      url.pathname.endsWith("/conversations/search")
        ? { items: [conversation("session-a")], next_page_id: null }
        : {
            items: [message("dst", "synthetic", "user", timestamp)],
            next_page_id: null,
          },
    );
    const batch = await syncAgentServer({
      source: { ...f.source, eventTimeZone: "America/New_York" },
      client: f.client,
      cursor: null,
    });
    assert.equal(batch.messages[0].sourceTime, null);
  }
});

test("separate visible content blocks retain a boundary rather than merging words", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const event = message("a1", "first");
  event.llm_message.content.push({ type: "text", text: "second" });
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? { items: [conversation("session-a")], next_page_id: null }
      : { items: [event], next_page_id: null },
  );
  const batch = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
  });
  assert.equal(batch.messages[0].text, "first\nsecond");
});

test("current root authorization is rechecked before each typed event read", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, (url) => {
    if (url.pathname.endsWith("/conversations/search")) {
      f.store.setSource({ ...f.source, approvedRoots: [] });
      return { items: [conversation("session-a")], next_page_id: null };
    }
    return { items: [message("a1", "now revoked")], next_page_id: null };
  });
  await assert.rejects(
    syncAgentServer({
      source: f.source,
      client: f.client,
      cursor: null,
      getCurrentSource: () => f.store.getSource("source-a"),
    }),
    { code: "FORBIDDEN" },
  );
  assert.equal(
    f.requests.some((request) => request.path.includes("/events/")),
    false,
  );
});

test("noncanonical path identities cannot redirect a typed event read into another API", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? {
          items: [conversation("../settings/secrets?ignored")],
          next_page_id: null,
        }
      : { items: [], next_page_id: null },
  );
  await assert.rejects(
    syncAgentServer({ source: f.source, client: f.client, cursor: null }),
    { code: "UNSUPPORTED_SOURCE" },
  );
  assert.equal(f.requests.length, 1);
});

test(
  "cancelled typed-client reads drain within the configured deadline without starting another request",
  { timeout: 6000 },
  async (t) => {
    const { syncAgentServer } =
      await import("../src/connectors/agent-server.mjs");
    let opened;
    const started = new Promise((resolve) => {
      opened = resolve;
    });
    let requests = 0;
    const server = createServer(() => {
      requests++;
      opened();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const client = createAgentServerClient({
      host: `http://127.0.0.1:${server.address().port}`,
    });
    const source = {
      ...sampleSource(),
      kind: "agent_server",
      approvedRoots: ["/approved"],
    };
    const control = new AbortController();
    const before = Date.now();
    const pending = syncAgentServer({
      source,
      client,
      cursor: null,
      signal: control.signal,
    });
    const rejected = assert.rejects(pending, { code: "UNAVAILABLE" });
    await started;
    control.abort();
    await rejected;
    assert.ok(Date.now() - before < 3000);
    assert.equal(requests, 1);
  },
);

test("initial and stale history never becomes live merely because it was captured now", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const start = Date.parse("2026-12-08T12:00:00Z");
  let later = false;
  const f = await fixture(t, (url) => {
    if (url.pathname.endsWith("/conversations/search"))
      return { items: [conversation("session-a")], next_page_id: null };
    return {
      items: later
        ? [
            message("old", "旧经历", "user", "2026-12-08T11:00:00Z"),
            message("new", "刚刚的表达", "user", "2026-12-08T12:00:05Z"),
            message("unknown", "未知时间", "user", "invalid"),
          ]
        : [message("initial", "首次导入", "user")],
      next_page_id: null,
    };
  });

  const first = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
    now: () => start,
  });
  assert.equal(first.messages[0].ingestionMode, "initial_sync");
  f.store.ingest("source-a", first);
  later = true;
  const next = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: first.nextCursor,
    now: () => start + 6000,
  });
  assert.deepEqual(
    next.messages
      .map((item) => [item.messageId, item.ingestionMode, item.completion])
      .toSorted((a, b) => a[0].localeCompare(b[0])),
    [
      ["new", "live", "complete"],
      ["old", "backfill", "complete"],
      ["unknown", "unknown", "complete"],
    ],
  );
});

test("the first question in a newly discovered conversation triggers once, including after cooldown", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const { createMichoPersonalityWorker } =
    await import("../src/emotional/personality-worker.mjs");
  const start = Date.parse("2026-12-08T12:00:00Z");
  let clock = start;
  const catalog = [];
  const events = new Map();
  const f = await fixture(t, (url) => {
    if (url.pathname.endsWith("/conversations/search")) {
      // Creation can race the catalog request between two collector polls.
      if (catalog.length) clock += 1000;
      return { items: catalog, next_page_id: null };
    }
    return {
      items: events.get(url.pathname.split("/")[3]) ?? [],
      next_page_id: null,
    };
  });
  f.source.scopeMappings = [
    { root: "/approved", scope: { kind: "project", projectId: "project-a" } },
  ];
  f.store.setSource(f.source);
  f.store.setMichoSession({
    conversationId: "micho",
    profileId: "profile",
    backendId: "local",
    updatedAt: new Date(start).toISOString(),
  });
  f.store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  const inputs = [];
  const worker = createMichoPersonalityWorker({
    store: f.store,
    now: () => clock,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: f.source.id, sessions: { mode: "all" } }],
    }),
    analyze: async (input) => {
      inputs.push(input);
      return {
        signal: "none",
        suggestedAction: "none",
        target: "self",
        confidence: "high",
        intensity: "low",
        evidence: [input.user.text],
        needs: [],
        action: "care",
        response: "啧，新问题我也看着呢。",
        reason: "回应当前问题",
        bypassCooldown: false,
        newSituation: true,
        cooldownMinutes: 1,
        contactPreference: "unchanged",
        relationshipChange: null,
      };
    },
  });
  const sync = async () => {
    const batch = await syncAgentServer({
      source: f.source,
      client: f.client,
      cursor: f.store.getCursor(f.source.id, "agent-server-reconcile"),
      now: () => clock,
    });
    f.store.ingest(f.source.id, batch);
  };
  await sync();

  for (const sessionId of ["first", "after-cooldown"]) {
    clock += 61000;
    catalog.unshift({
      ...conversation(sessionId, "Agent"),
      created_at: new Date(clock + 500).toISOString(),
      execution_status: "running",
    });
    events.set(sessionId, [
      message(
        `${sessionId}-user`,
        "给我一条整理文件的建议",
        "user",
        new Date(clock + 750).toISOString(),
      ),
    ]);

    await sync();
    const user = f.store.findMessages({ sessionId })[0];
    const result = await worker.processTurn(user);

    assert.equal(result.status, "generated", result.reason);
    assert.equal(result.timeline.userRef.sessionId, sessionId);
    assert.equal(result.timeline.directDelivery, undefined);
    assert.equal(result.timeline.chat.status, "unopened");
    assert.equal(user.turnComplete, false);
    await sync();
    assert.equal((await worker.processTurn(user)).reason, "duplicate");
  }
  assert.equal(inputs.length, 2);
  assert.ok(inputs.every((input) => input.answer === null));
  assert.equal(f.store.listMichoTimeline().length, 2);
});

test("an observed empty conversation accepts its first new question but not old or unknown-time backfill", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const start = Date.parse("2026-12-08T12:00:00Z");
  let later = false;
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? { items: [conversation("session-a")], next_page_id: null }
      : {
          items: later
            ? [
                message("new", "首个新问题", "user", "2026-12-08T12:00:01Z"),
                message("old", "导入旧问题", "user", "2026-12-08T11:00:00Z"),
                message("unknown", "时间不明", "user", "invalid"),
              ]
            : [],
          next_page_id: null,
        },
  );
  const first = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
    now: () => start,
  });
  f.store.ingest(f.source.id, first);
  later = true;

  const next = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: f.store.getCursor(f.source.id, "agent-server-reconcile"),
    now: () => start + 2000,
  });

  assert.equal(
    next.messages.find((item) => item.messageId === "new").ingestionMode,
    "live",
  );
  assert.notEqual(
    next.messages.find((item) => item.messageId === "old").ingestionMode,
    "live",
  );
  assert.notEqual(
    next.messages.find((item) => item.messageId === "unknown").ingestionMode,
    "live",
  );
});

test("discovering old or clock-uncertain sessions later does not bootstrap contact, and legacy cursors stay conservative", async (t) => {
  const { syncAgentServer } =
    await import("../src/connectors/agent-server.mjs");
  const start = Date.parse("2026-12-08T12:00:00Z");
  let later = false;
  const f = await fixture(t, (url) =>
    url.pathname.endsWith("/conversations/search")
      ? {
          items: later
            ? [
                conversation("old"),
                {
                  ...conversation("unknown"),
                  created_at: "2026-12-08T12:00:01",
                },
                { ...conversation("fork"), created_at: "2026-12-08T12:00:01Z" },
              ]
            : [],
          next_page_id: null,
        }
      : {
          items: [
            message(
              "user",
              "旧会话刚刚被发现",
              "user",
              url.pathname.includes("/fork/")
                ? "2026-12-08T12:00:00.500Z"
                : "2026-12-08T12:00:02Z",
            ),
          ],
          next_page_id: null,
        },
  );
  const first = await syncAgentServer({
    source: f.source,
    client: f.client,
    cursor: null,
    now: () => start,
  });
  later = true;
  const legacy = JSON.parse(first.nextCursor);
  delete legacy.liveSince;

  for (const cursor of [first.nextCursor, JSON.stringify(legacy), null]) {
    const next = await syncAgentServer({
      source: f.source,
      client: f.client,
      cursor,
      now: () => start + 3000,
    });
    assert.ok(
      next.messages.every((item) => item.ingestionMode === "initial_sync"),
    );
  }
});
