import test from "node:test";
import assert from "node:assert/strict";
import { memoryFixture, sampleBatch, sampleSource } from "./helpers.mjs";
import { createEmotionWorker } from "../src/emotional/companion.mjs";
import { createCareDispatcher } from "../src/emotional/dispatcher.mjs";

function userBatch(text) {
  const batch = sampleBatch({ text, messageId: "user-care" });
  batch.messages[0].role = "user";
  batch.messages[0].ingestionMode = "live";
  batch.messages[0].completion = "complete";
  return batch;
}

test("dispatcher stays inert without an explicit Micho session binding", async (t) => {
  const { store } = await memoryFixture(t);
  const calls = [];
  const dispatcher = createCareDispatcher({ store, client: { async sendEvent(...args) { calls.push(args); } } });
  assert.deepEqual(await dispatcher.processOne(), { status: "unbound" });
  assert.deepEqual(calls, []);
});

test("dispatcher sends one quoted user message and recovery does not duplicate a dispatched intent", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setCompanionSettings({ analysisEnabled: true, proactiveContactEnabled: true });
  store.ingest("source-a", userBatch("这次结果让我很挫败"));
  const emotion = createEmotionWorker({ store, now: () => Date.parse("2026-12-11T12:00:00Z") });
  const observed = await emotion.processOne();
  store.setMichoSession({ conversationId: "micho-conversation", profileId: "micho-profile", backendId: "default-local", updatedAt: "2026-12-11T12:00:00Z" });
  const calls = [];
  const dispatcher = createCareDispatcher({ store, now: () => Date.parse("2026-12-11T12:01:00Z"), client: { async sendEvent(...args) { calls.push(args); } } });

  const sent = await dispatcher.processOne();
  assert.equal(sent.status, "dispatched");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "micho-conversation");
  assert.equal(calls[0][1].role, "user");
  assert.match(calls[0][1].content[0].text, /<quoted-user-message>/u);
  assert.match(calls[0][1].content[0].text, /这次结果让我很挫败/u);
  assert.equal(store.listCareIntents()[0].status, "dispatched");
  assert.equal((await dispatcher.processOne()).status, "idle");
  assert.equal(calls.length, 1);
  assert.ok(observed.intent);
});

test("dispatcher failure leaves a retryable intent and never logs the quoted text", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setCompanionSettings({ analysisEnabled: true, proactiveContactEnabled: true });
  store.ingest("source-a", userBatch("秘密内容，这次结果让我很挫败，不应进入错误日志"));
  await createEmotionWorker({ store, now: () => Date.parse("2026-12-11T12:00:00Z") }).processOne();
  store.setMichoSession({ conversationId: "micho-conversation", profileId: "micho-profile", backendId: null, updatedAt: "2026-12-11T12:00:00Z" });
  const dispatcher = createCareDispatcher({ store, now: () => Date.parse("2026-12-11T12:01:00Z"), client: { async sendEvent() { throw new Error("downstream unavailable"); } } });
  await assert.rejects(dispatcher.processOne(), /downstream unavailable/u);
  assert.equal(store.listCareIntents()[0].status, "queued");
  assert.equal(JSON.stringify(store.listCareIntents()).includes("秘密内容"), false);
});
