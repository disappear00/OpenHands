import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  ConversationClient,
  ServerClient,
} from "@openhands/typescript-client/clients";
import {
  memoryFixture,
  sampleBatch,
  sampleSource,
  readerAccess,
} from "./helpers.mjs";
import { createMemoryAuth } from "../src/auth.mjs";
import { createMemoryAdminClient } from "../src/client.mjs";
import { startMemoryServer } from "../src/server.mjs";
import { createMichoCardChat } from "../src/emotional/card-chat.mjs";
import { createMichoPersonalityWorker } from "../src/emotional/personality-worker.mjs";
import { openMemoryStore } from "../src/store.mjs";

test("HTTP card open creates one titled full-profile chat only on click, recovering ambiguous creation, title and message writes", async (t) => {
  const f = await memoryFixture(t);
  f.store.setSource({ ...sampleSource(), approvedRoots: [f.directory] });
  const identity = {
    backendId: "local",
    profileId: "profile",
    updatedAt: "2026-12-08T12:00:00Z",
  };
  f.store.setMichoIdentity(identity);
  f.store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  const batch = sampleBatch({ text: "又有点紧张了" });
  batch.conversations[0].cwd = join(f.directory, "..", "unapproved");
  Object.assign(batch.messages[0], {
    role: "user",
    ingestionMode: "live",
    completion: "complete",
  });
  f.store.ingest("source-a", batch);
  const worker = createMichoPersonalityWorker({
    store: f.store,
    accessProvider: readerAccess,
    now: () => Date.parse(identity.updatedAt),
    analyze: async () => ({
      action: "care",
      response: "慢慢来，我在。",
      evidence: [batch.messages[0].text],
      confidence: "high",
      target: "self",
      contactPreference: "unchanged",
      bypassCooldown: false,
      newSituation: false,
      nextEligibleAt: null,
    }),
  });
  const { timeline: card } = await worker.processTurn(
    f.store.findMessages()[0],
  );
  const conversations = new Map(),
    messages = new Map(),
    creates = [],
    titles = [],
    sends = [];
  let failCreate = true,
    failTitle = true,
    failSend = true;
  const agent = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/server_info")
      return res.end(
        JSON.stringify({
          capabilities: ["conversation_assistant_messages_v1"],
        }),
      );
    if (req.method === "GET") {
      const conversation = conversations.get(req.url.split("/").at(-1));
      if (!conversation) {
        res.statusCode = 404;
        return res.end("{}");
      }
      return res.end(JSON.stringify(conversation));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (req.url === "/api/conversations") {
      creates.push(body);
      const conversation = {
        id: body.conversation_id,
        launched_agent_profile: { agent_profile_id: body.agent_profile_id },
        tags: body.tags,
        title: null,
      };
      conversations.set(conversation.id, conversation);
      if (failCreate) {
        failCreate = false;
        return res.destroy();
      }
      return res.end(JSON.stringify(conversation));
    }
    if (req.method === "PATCH") {
      titles.push(body.title);
      conversations.get(req.url.split("/").at(-1)).title = body.title;
      if (failTitle) {
        failTitle = false;
        return res.destroy();
      }
      return res.end('{"success":true}');
    }
    sends.push(body);
    messages.set(body.event_id, body.text);
    if (failSend) {
      failSend = false;
      return res.destroy();
    }
    res.end('{"success":true}');
  });
  agent.listen(0, "127.0.0.1");
  await once(agent, "listening");
  f.cleanup(async () => {
    agent.closeAllConnections();
    await new Promise((resolve) => agent.close(resolve));
  });
  const options = {
    host: `http://127.0.0.1:${agent.address().port}`,
    apiKey: "synthetic",
    timeout: 1000,
  };
  const controller = createMichoCardChat({
    store: f.store,
    client: new ConversationClient(options),
    server: new ServerClient(options),
    accessProvider: readerAccess,
  });
  const auth = createMemoryAuth({
    credentialDir: join(f.directory, "credentials"),
  });
  const api = await startMemoryServer({
    store: f.store,
    auth,
    port: 0,
    openMichoCardChat: controller.open,
  });
  f.cleanup(() => api.close());
  const paired = auth.pair((await readFile(auth.pairCodePath, "utf8")).trim());
  let memory = createMemoryAdminClient({
    baseUrl: api.url,
    token: paired.token,
    timeoutMs: 5000,
  });

  const reader = auth.issueToken(auth.authenticate(paired.token), {
    role: "reader",
    sourceId: null,
    sessionGrants: readerAccess().sessionGrants,
    allowedProjects: ["project-a"],
    allowPersonal: true,
  });
  const denied = await fetch(
    `${api.url}/api/agent-memory/v1/companion/personality/chat`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${reader.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id: card.id, identity }),
    },
  );
  assert.equal(denied.status, 403);

  assert.equal(creates.length, 0);
  assert.equal(sends.length, 0);
  await assert.rejects(
    memory.openMichoCardChat(card.id, { ...identity, backendId: "foreign" }),
  );
  assert.equal(creates.length, 0);
  await assert.rejects(memory.openMichoCardChat(card.id, identity));
  await assert.rejects(memory.openMichoCardChat(card.id, identity));
  await assert.rejects(memory.openMichoCardChat(card.id, identity));
  await api.close();
  f.store.close();
  const reopened = openMemoryStore({
    databasePath: join(f.directory, "memory.sqlite"),
  });
  f.store = reopened;
  f.cleanup(() => reopened.close());
  const recoveredController = createMichoCardChat({
    store: reopened,
    client: new ConversationClient(options),
    server: new ServerClient(options),
    accessProvider: readerAccess,
  });
  const recoveredApi = await startMemoryServer({
    store: reopened,
    auth: createMemoryAuth({ credentialDir: join(f.directory, "credentials") }),
    port: 0,
    openMichoCardChat: recoveredController.open,
  });
  f.cleanup(() => recoveredApi.close());
  memory = createMemoryAdminClient({
    baseUrl: recoveredApi.url,
    token: paired.token,
    timeoutMs: 5000,
  });
  const result = await memory.openMichoCardChat(card.id, identity);
  assert.equal(result.conversationId, card.id);
  await Promise.all([
    memory.openMichoCardChat(card.id, identity),
    memory.openMichoCardChat(card.id, identity),
  ]);
  assert.equal(creates.length, 1);
  assert.equal(creates[0].agent_profile_id, identity.profileId);
  assert.equal(conversations.get(card.id).title, card.response);
  assert.deepEqual(titles, [card.response]);
  assert.equal(creates[0].workspace.working_dir, f.directory);
  assert.equal(creates[0].initial_message, undefined);
  assert.equal(creates[0].agent_settings, undefined);
  assert.equal(messages.size, 1);
  assert.deepEqual(sends[0], sends[1]);
  assert.equal(sends[0].text, card.response);
  assert.equal(sends[0].run, false);
  assert.equal(f.store.listMichoTimeline()[0].chat.status, "ready");
  conversations.get(card.id).title = null;
  await memory.openMichoCardChat(card.id, identity);
  assert.equal(conversations.get(card.id).title, card.response);
  conversations.get(card.id).title = "我的聊天名称";
  await memory.openMichoCardChat(card.id, identity);
  assert.equal(conversations.get(card.id).title, "我的聊天名称");
  assert.equal(titles.length, 2);
  assert.equal(sends.length, 2, "reopening does not append another message");
  conversations.delete(card.id);
  await assert.rejects(memory.openMichoCardChat(card.id, identity));
  assert.equal(
    creates.length,
    1,
    "an intentionally deleted chat is not resurrected",
  );
});

test("card titles are single-line bounded public previews without cutting a Unicode character", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  const identity = {
    backendId: "local",
    profileId: "profile",
    updatedAt: "2026-12-08T12:00:00Z",
  };
  store.setMichoIdentity(identity);
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  const batch = sampleBatch({ text: "A current question" });
  Object.assign(batch.messages[0], {
    role: "user",
    ingestionMode: "live",
    completion: "complete",
  });
  store.ingest("source-a", batch);
  const state = store.getMichoPersonality();
  const card = store.saveMichoDecision({
    id: randomUUID(),
    eventKey: "current-question",
    bindingKey: state.bindingKey,
    expectedRevision: state.revision,
    userRef: batch.messages[0],
    answerRef: null,
    kind: "care",
    status: "generated",
    reason: "Current question",
    response: `一起聊聊\n\n${"🌱".repeat(80)}`,
    createdAt: identity.updatedAt,
    nextEligibleAt: null,
    analysis: null,
  });
  let title;
  let text;
  const controller = createMichoCardChat({
    store,
    accessProvider: readerAccess,
    server: {
      getServerInfo: async () => ({
        capabilities: ["conversation_assistant_messages_v1"],
      }),
    },
    client: {
      getConversation: async () => ({
        id: card.id,
        title: null,
        tags: { michocard: card.id },
        launched_agent_profile: { agent_profile_id: identity.profileId },
      }),
      updateConversation: async (_id, update) => {
        title = update.title;
      },
      sendEvent: async (_id, event) => {
        text = event.text;
      },
    },
  });

  await controller.open(card.id, identity);

  assert.equal(title, `一起聊聊 ${"🌱".repeat(54)}…`);
  assert.equal(
    text,
    card.response,
    "title formatting leaves the public message unchanged",
  );
});

for (const guard of [
  "disabled",
  "revoked",
  "unsupported",
  "wrong-profile",
  "inflight",
  "no-workspace",
]) {
  test(`card chat respects ${guard} without creating or sending a public conversation`, async (t) => {
    const { store, directory } = await memoryFixture(t);
    store.setSource(sampleSource());
    const identity = {
      backendId: "local",
      profileId: "profile",
      updatedAt: "2026-12-08T12:00:00Z",
    };
    store.setMichoIdentity(identity);
    store.setCompanionSettings({
      analysisEnabled: true,
      proactiveContactEnabled: true,
    });
    const batch = sampleBatch({ text: "A current question" });
    batch.conversations[0].cwd = directory;
    Object.assign(batch.messages[0], {
      role: "user",
      ingestionMode: "live",
      completion: "complete",
    });
    store.ingest("source-a", batch);
    const state = store.getMichoPersonality();
    const card = store.saveMichoDecision({
      id: randomUUID(),
      eventKey: "current-question",
      bindingKey: state.bindingKey,
      expectedRevision: state.revision,
      userRef: batch.messages[0],
      answerRef: null,
      kind: "care",
      status: "generated",
      reason: "Current question",
      response: "I am here.",
      createdAt: identity.updatedAt,
      nextEligibleAt: null,
      analysis: null,
    });
    if (guard === "disabled")
      store.setCompanionSettings({ proactiveContactEnabled: false });
    if (guard === "revoked")
      store.setSource({ ...sampleSource(), enabled: false });
    let creates = 0,
      sends = 0;
    const controller = createMichoCardChat({
      store,
      accessProvider: readerAccess,
      server: {
        getServerInfo: async () => ({
          capabilities:
            guard === "unsupported"
              ? []
              : ["conversation_assistant_messages_v1"],
        }),
      },
      client: {
        getConversation: async () => {
          if (guard === "no-workspace")
            throw Object.assign(new Error("Synthetic missing chat"), {
              status: 404,
            });
          if (guard === "inflight")
            store.setCompanionSettings({ proactiveContactEnabled: false });
          return {
            id: card.id,
            title: "Existing chat",
            tags: { michocard: card.id },
            launched_agent_profile: {
              agent_profile_id:
                guard === "wrong-profile" ? "foreign" : identity.profileId,
            },
          };
        },
        createConversation: async () => {
          creates++;
        },
        sendEvent: async () => {
          sends++;
        },
      },
    });

    await assert.rejects(async () => controller.open(card.id, identity));

    assert.equal(creates, 0);
    assert.equal(sends, 0);
  });
}
