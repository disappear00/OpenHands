import test from "node:test";
import assert from "node:assert/strict";
import { memoryFixture, sampleBatch, sampleSource } from "./helpers.mjs";
import { createEmotionWorker } from "../src/emotional/companion.mjs";
import {
  createCareDispatcher,
  createMichoDirectDispatcher,
} from "../src/emotional/dispatcher.mjs";
import { createMichoPersonalityWorker } from "../src/emotional/personality-worker.mjs";
import {
  ConversationClient,
  ServerClient,
} from "@openhands/typescript-client/clients";
import { createServer } from "node:http";
import { once } from "node:events";
import { readerAccess } from "./helpers.mjs";
import { isMichoCarePrompt } from "../src/client.mjs";
import { openMemoryStore } from "../src/store.mjs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Exercise only persisted pre-upgrade delivery records. New cards do not queue
// this legacy dispatcher, and the managed runtime never runs it anymore.
function legacyDelivery(f, card) {
  const destination = f.store.getMichoSession();
  f.store.close();
  const db = new DatabaseSync(join(f.directory, "memory.sqlite"));
  const stored = JSON.parse(
    db.prepare("SELECT data FROM micho_timeline WHERE id=?").get(card.id).data,
  );
  stored.directDelivery = {
    status: "pending",
    destination,
    eventId: card.id,
    attempt: 0,
    nextAttemptAt: 0,
  };
  db.prepare("UPDATE micho_timeline SET data=? WHERE id=?").run(
    JSON.stringify(stored),
    card.id,
  );
  db.close();
  f.store = openMemoryStore({
    databasePath: join(f.directory, "memory.sqlite"),
  });
  const reopened = f.store;
  f.cleanup(() => reopened.close());
  return reopened;
}

function userBatch(text) {
  const batch = sampleBatch({ text, messageId: "user-care" });
  batch.messages[0].role = "user";
  batch.messages[0].ingestionMode = "live";
  batch.messages[0].completion = "complete";
  return batch;
}

test("legacy direct action retry retains its card and message UUID after an ambiguous HTTP failure", async (t) => {
  let clock = Date.parse("2026-12-08T12:00:00Z"),
    analyzed = 0;
  const f = await memoryFixture(t);
  f.store.setSource(sampleSource());
  f.store.setMichoSession({
    conversationId: "micho",
    profileId: "profile",
    backendId: "local",
    updatedAt: new Date(clock).toISOString(),
  });
  f.store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  const batch = userBatch("又遇到这个问题了");
  batch.messages.push({
    ...batch.messages[0],
    messageId: "answer",
    role: "assistant",
    text: "主回答已完成。",
    turnComplete: true,
  });
  f.store.ingest("source-a", batch);
  const worker = createMichoPersonalityWorker({
    store: f.store,
    accessProvider: readerAccess,
    now: () => clock,
    analyze: async () => {
      analyzed++;
      return {
        action: "care",
        response: "啧，又来折腾啦？我看着呢。",
        evidence: ["又遇到这个问题了"],
        confidence: "low",
        target: "self",
        mainAnswerAddressed: true,
        nextEligibleAt: null,
        contactPreference: "unchanged",
        bypassCooldown: false,
        newSituation: false,
      };
    },
  });
  const card = await worker.processTurn(
    f.store.findMessages({ messageId: "user-care" })[0],
  );
  legacyDelivery(f, card.timeline);
  const received = [],
    committed = new Map();
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/server_info")
      return res.end(
        JSON.stringify({
          version: "1.66.0",
          capabilities: ["conversation_assistant_messages_v1"],
        }),
      );
    if (req.method === "GET")
      return res.end(
        JSON.stringify({
          id: "micho",
          launched_agent_profile: { agent_profile_id: "profile" },
        }),
      );
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    received.push(body);
    committed.set(body.event_id, body.text);
    if (received.length === 1) return res.destroy();
    res.end(JSON.stringify({ success: true }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  f.cleanup(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const options = {
    host: `http://127.0.0.1:${server.address().port}`,
    apiKey: "artificial-key",
    timeout: 2000,
  };
  const client = new ConversationClient(options),
    info = new ServerClient(options);
  const first = createMichoDirectDispatcher({
    store: f.store,
    client,
    server: info,
    now: () => clock,
  });
  assert.equal((await first.processOne()).status, "failed");
  assert.equal(f.store.listMichoTimeline()[0].status, "generated");
  f.store.close();
  const reopened = openMemoryStore({
    databasePath: join(f.directory, "memory.sqlite"),
  });
  f.cleanup(() => reopened.close());
  clock += 60001;
  const retry = createMichoDirectDispatcher({
    store: reopened,
    client,
    server: info,
    now: () => clock,
  });
  assert.equal((await retry.processOne()).status, "dispatched");
  assert.equal((await retry.processOne()).status, "idle");
  assert.equal(committed.size, 1);
  assert.deepEqual(received[0], received[1]);
  assert.deepEqual(received[0], {
    kind: "AssistantMessage",
    event_id: card.timeline.id,
    text: card.timeline.response,
    run: false,
  });
  assert.equal(analyzed, 1);
});

for (const guard of [
  "consent",
  "consent-inflight",
  "binding",
  "feedback",
  "reader",
  "capability",
  "profile",
]) {
  test(`direct delivery rechecks ${guard} without losing the published card or sending a user turn`, async (t) => {
    const f = await memoryFixture(t);
    let store = f.store;
    const clock = Date.parse("2026-12-08T12:00:00Z");
    store.setSource(sampleSource());
    store.setMichoSession({
      conversationId: "micho",
      profileId: "profile",
      backendId: "local",
      updatedAt: new Date(clock).toISOString(),
    });
    store.setCompanionSettings({
      analysisEnabled: true,
      proactiveContactEnabled: true,
    });
    const batch = userBatch("又遇到这个问题了");
    batch.messages.push({
      ...batch.messages[0],
      messageId: "answer",
      role: "assistant",
      text: "主回答已完成。",
      turnComplete: true,
    });
    store.ingest("source-a", batch);
    const worker = createMichoPersonalityWorker({
      store,
      accessProvider: readerAccess,
      now: () => clock,
      analyze: async () => ({
        action: "care",
        response: "啧，又来折腾啦？",
        evidence: ["又遇到这个问题了"],
        confidence: "high",
        target: "self",
        mainAnswerAddressed: true,
        nextEligibleAt: null,
        contactPreference: "unchanged",
        bypassCooldown: false,
        newSituation: false,
      }),
    });
    const { timeline: card } = await worker.processTurn(
      store.findMessages({ messageId: "user-care" })[0],
    );
    store = legacyDelivery(f, card);
    if (guard === "consent") {
      store.setCompanionSettings({ proactiveContactEnabled: false });
      store.setCompanionSettings({ proactiveContactEnabled: true });
    }
    if (guard === "binding")
      store.migrateMichoSession({
        from: store.getMichoSession(),
        to: { ...store.getMichoSession(), conversationId: "branch" },
      });
    if (guard === "feedback") store.provideMichoFeedback(card.id, "not_now");
    let posts = 0;
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.method === "POST") {
        posts++;
        return res.end('{"success":true}');
      }
      if (guard === "consent-inflight" && req.url !== "/server_info") {
        store.setCompanionSettings({ proactiveContactEnabled: false });
        store.setCompanionSettings({ proactiveContactEnabled: true });
      }
      res.end(
        JSON.stringify(
          req.url === "/server_info"
            ? {
                capabilities:
                  guard === "capability"
                    ? []
                    : ["conversation_assistant_messages_v1"],
              }
            : {
                id: "micho",
                launched_agent_profile: {
                  agent_profile_id:
                    guard === "profile" ? "replacement" : "profile",
                },
              },
        ),
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const options = {
      host: `http://127.0.0.1:${server.address().port}`,
      apiKey: "artificial-key",
      timeout: 2000,
    };
    const client = new ConversationClient(options),
      info = new ServerClient(options);
    t.after(async () => {
      client.close();
      info.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    const dispatcher = createMichoDirectDispatcher({
      store,
      client,
      server: info,
      now: () => clock,
      accessProvider: () =>
        guard === "reader"
          ? { ...readerAccess(), sessionGrants: [] }
          : readerAccess(),
    });
    await dispatcher.processOne();
    const saved = store
      .listMichoTimeline()
      .find((event) => event.id === card.id);
    assert.equal(posts, 0);
    assert.equal(saved.response, card.response);
    assert.equal(
      saved.directDelivery.status,
      ["capability", "profile"].includes(guard) ? "failed" : "cancelled",
    );
    assert.equal(
      store.findMessages().filter((message) => message.role === "user").length,
      1,
    );
  });
}

test("dispatcher stays inert without an explicit Micho session binding", async (t) => {
  const { store } = await memoryFixture(t);
  const calls = [];
  const dispatcher = createCareDispatcher({
    store,
    client: {
      async sendEvent(...args) {
        calls.push(args);
      },
    },
  });
  assert.deepEqual(await dispatcher.processOne(), { status: "unbound" });
  assert.deepEqual(calls, []);
});

test("dispatcher sends one quoted user message and recovery does not duplicate a dispatched intent", async (t) => {
  const { store, directory } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  store.ingest("source-a", userBatch("这次结果让我很挫败"));
  const emotion = createEmotionWorker({
    store,
    now: () => Date.parse("2026-12-11T12:00:00Z"),
  });
  const observed = await emotion.processOne();
  store.setMichoSession({
    conversationId: "micho-conversation",
    profileId: "micho-profile",
    backendId: "default-local",
    updatedAt: "2026-12-11T12:00:00Z",
  });
  const calls = [];
  const dispatcher = createCareDispatcher({
    store,
    now: () => Date.parse("2026-12-11T12:01:00Z"),
    client: {
      async sendEvent(...args) {
        calls.push(args);
      },
    },
  });

  const sent = await dispatcher.processOne();
  assert.equal(sent.status, "dispatched");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "micho-conversation");
  assert.equal(calls[0][1].role, "user");
  assert.match(calls[0][1].content[0].text, /<quoted-user-message>/u);
  assert.match(calls[0][1].content[0].text, /这次结果让我很挫败/u);
  assert.equal(isMichoCarePrompt(calls[0][1].content[0].text), true);
  assert.doesNotMatch(calls[0][1].content[0].text, /温柔|克制/u);
  assert.equal(store.listCareIntents()[0].status, "dispatched");
  assert.equal((await dispatcher.processOne()).status, "idle");
  assert.equal(calls.length, 1);
  assert.ok(observed.intent);
  store.close();
  const restarted = openMemoryStore({
    databasePath: join(directory, "memory.sqlite"),
  });
  try {
    const [intent] = restarted.listCareIntents({ status: "dispatched" });
    assert.equal(intent.conversationId, "micho-conversation");
    assert.equal(intent.dispatchedAt, "2026-12-11T12:01:00.000Z");
    assert.equal(
      (
        await createCareDispatcher({
          store: restarted,
          client: {
            async sendEvent() {
              assert.fail("must not dispatch twice");
            },
          },
        }).processOne()
      ).status,
      "idle",
    );
  } finally {
    restarted.close();
  }
});

test("dispatcher failure leaves a retryable intent and never logs the quoted text", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  store.ingest(
    "source-a",
    userBatch("秘密内容，这次结果让我很挫败，不应进入错误日志"),
  );
  await createEmotionWorker({
    store,
    now: () => Date.parse("2026-12-11T12:00:00Z"),
  }).processOne();
  store.setMichoSession({
    conversationId: "micho-conversation",
    profileId: "micho-profile",
    backendId: null,
    updatedAt: "2026-12-11T12:00:00Z",
  });
  const dispatcher = createCareDispatcher({
    store,
    now: () => Date.parse("2026-12-11T12:01:00Z"),
    client: {
      async sendEvent() {
        throw new Error("downstream unavailable");
      },
    },
  });
  await assert.rejects(dispatcher.processOne(), /downstream unavailable/u);
  assert.equal(store.listCareIntents()[0].status, "queued");
  assert.equal(
    JSON.stringify(store.listCareIntents()).includes("秘密内容"),
    false,
  );
});

test("contact settings defer already queued care and take effect without restarting the dispatcher", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  store.ingest("source-a", userBatch("我有点焦虑"));
  const now = Date.parse("2026-12-11T12:00:00Z");
  await createEmotionWorker({ store, now: () => now }).processOne();
  store.setMichoSession({
    conversationId: "micho-conversation",
    profileId: "micho-profile",
    backendId: null,
    updatedAt: new Date(now).toISOString(),
  });
  const calls = [];
  const sendEvent = async (...args) => {
    calls.push(args);
  };
  const dispatcher = createCareDispatcher({
    store,
    now: () => now,
    client: { sendEvent },
  });
  for (const patch of [
    { proactiveContactEnabled: false },
    {
      proactiveContactEnabled: true,
      quietHours: { start: "11:00", end: "13:00" },
    },
    { quietHours: null, dailyLimit: 0 },
  ]) {
    store.setCompanionSettings({ ...store.getCompanionSettings(), ...patch });
    await dispatcher.processOne();
    assert.equal(calls.length, 0);
    assert.equal(store.listCareIntents()[0].status, "queued");
  }
  store.setCompanionSettings({
    ...store.getCompanionSettings(),
    dailyLimit: 3,
  });
  assert.equal((await dispatcher.processOne()).status, "dispatched");
  assert.equal(calls.length, 1);
});

test("edited cooldown and daily caps also constrain already queued messages", async (t) => {
  const { store } = await memoryFixture(t);
  const now = Date.parse("2026-12-11T12:00:00Z");
  store.setSource(sampleSource());
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
    cooldownMs: 0,
  });
  const worker = createEmotionWorker({ store, now: () => now });
  for (const id of ["care-1", "care-2"]) {
    const batch = userBatch("我有点焦虑");
    batch.messages[0].messageId = id;
    store.ingest("source-a", batch);
    await worker.processOne();
  }
  store.setMichoSession({
    conversationId: "micho-conversation",
    profileId: "micho-profile",
    backendId: null,
    updatedAt: new Date(now).toISOString(),
  });
  store.setCompanionSettings({
    ...store.getCompanionSettings(),
    cooldownMs: 900000,
  });
  const calls = [];
  const dispatcher = createCareDispatcher({
    store,
    now: () => now,
    client: {
      async sendEvent(...args) {
        calls.push(args);
      },
    },
  });
  assert.equal((await dispatcher.processOne()).status, "dispatched");
  assert.equal((await dispatcher.processOne()).status, "cooldown");
  store.setCompanionSettings({
    ...store.getCompanionSettings(),
    cooldownMs: 0,
    dailyLimit: 1,
  });
  assert.equal((await dispatcher.processOne()).status, "daily_limit");
  assert.equal(calls.length, 1);
  store.setCompanionSettings({
    ...store.getCompanionSettings(),
    dailyLimit: 2,
  });
  assert.equal((await dispatcher.processOne()).status, "dispatched");
  assert.equal(calls.length, 2);
});
