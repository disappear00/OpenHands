import test from "node:test";
import assert from "node:assert/strict";
import { memoryFixture, sampleBatch, sampleSource } from "./helpers.mjs";
import {
  analyzeEmotionWithKeywords,
  buildEmotionObservation,
  createEmotionWorker,
  evaluateCareIntent,
  normalizeCompanionSettings,
} from "../src/emotional/companion.mjs";
import { openMemoryStore } from "../src/store.mjs";
import { join } from "node:path";

function userBatch(text, messageId = "user-1") {
  const batch = sampleBatch({ messageId, text });
  batch.messages[0].role = "user";
  batch.messages[0].ingestionMode = "live";
  batch.messages[0].completion = "complete";
  return batch;
}

test("keyword fallback recognizes the user's own signal but not reported speech", () => {
  assert.deepEqual(
    analyzeEmotionWithKeywords({ role: "user", text: "这次失败让我很挫败" })
      .suggestedAction,
    "check_in",
  );
  assert.equal(
    analyzeEmotionWithKeywords({ role: "user", text: "他说自己很焦虑" })
      .suggestedAction,
    "none",
  );
  assert.equal(
    analyzeEmotionWithKeywords({ role: "assistant", text: "用户很焦虑" }),
    null,
  );
});

test("the bound Micho conversation cannot feed its care prompts back into proactive analysis", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  store.setMichoSession({
    conversationId: "session-a",
    profileId: "micho-profile",
    backendId: null,
    updatedAt: new Date().toISOString(),
  });
  store.ingest(
    "source-a",
    userBatch("<quoted-user-message>我很焦虑</quoted-user-message>"),
  );
  assert.equal(
    (await createEmotionWorker({ store }).processOne()).reason,
    "micho_conversation",
  );
  assert.equal(store.listEmotionObservations().length, 0);
  assert.equal(store.listCareIntents().length, 0);
});

test("custom keyword categories replace defaults, match literal text without case sensitivity, and can be cleared", () => {
  const keywordRules = {
    distress: ["Overloaded", "a.*b"],
    positive: ["hooray"],
    highIntensity: ["burning out"],
  };
  const analyze = (text, rules = keywordRules) =>
    analyzeEmotionWithKeywords({
      message: { role: "user", text },
      keywordRules: rules,
    });
  assert.equal(analyze("I am OVERLOADED and burning out").intensity, "high");
  assert.equal(analyze("HOORAY, I finished").suggestedAction, "celebrate");
  assert.equal(analyze("今天有点焦虑"), null);
  assert.equal(analyze("a literal phrase b"), null);
  assert.equal(analyze("a.*b is a literal phrase").signal, "distress");
  assert.equal(
    analyze("overloaded", { distress: [], positive: [], highIntensity: [] }),
    null,
  );
});

test("a running worker uses saved keyword edits for new messages and preserves them across restart", async (t) => {
  const { store, directory, cleanup } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setCompanionSettings({
    analysisEnabled: true,
    keywordRules: { distress: ["overloaded"], positive: [], highIntensity: [] },
  });
  const worker = createEmotionWorker({ store });
  store.ingest("source-a", userBatch("I feel overloaded", "custom-1"));
  assert.equal((await worker.processOne()).status, "observed");
  store.setCompanionSettings({
    ...store.getCompanionSettings(),
    keywordRules: {
      distress: ["feeling blue"],
      positive: [],
      highIntensity: [],
    },
  });
  store.ingest("source-a", userBatch("I feel overloaded", "custom-2"));
  assert.equal((await worker.processOne()).status, "ignored");
  store.close();
  const reopened = openMemoryStore({
    databasePath: join(directory, "memory.sqlite"),
  });
  cleanup(() => reopened.close());
  reopened.ingest("source-a", userBatch("I am feeling blue", "custom-3"));
  assert.equal(
    (await createEmotionWorker({ store: reopened }).processOne()).status,
    "observed",
  );
  assert.equal(reopened.listEmotionObservations().length, 2);
});

test("observation creation ignores backfill, incomplete and assistant messages", () => {
  const ref = {
    sourceId: "source-a",
    sessionId: "session-a",
    segmentId: "live",
    messageId: "m1",
    revision: "r1",
  };
  const analysis = {
    signal: "distress",
    suggestedAction: "check_in",
    target: "self",
    intensity: "medium",
    confidence: "medium",
  };
  const base = {
    ref,
    role: "user",
    ingestionMode: "live",
    completion: "complete",
  };
  assert.ok(buildEmotionObservation({ message: base, analysis, now: 1000 }));
  assert.equal(
    buildEmotionObservation({
      message: { ...base, ingestionMode: "backfill" },
      analysis,
      now: 1000,
    }),
    null,
  );
  assert.equal(
    buildEmotionObservation({
      message: { ...base, completion: "incomplete" },
      analysis,
      now: 1000,
    }),
    null,
  );
  assert.equal(
    buildEmotionObservation({
      message: { ...base, role: "assistant" },
      analysis,
      now: 1000,
    }),
    null,
  );
});

test("care policy is opt-in and enforces cooldown, daily limit and quiet hours", () => {
  const observation = {
    id: "observation-1",
    ref: { sourceId: "source-a", sessionId: "session-a", messageId: "m1" },
    status: "active",
    target: "self",
    signal: "distress",
    intensity: "medium",
    expiresAt: "2026-12-12T00:00:00Z",
  };
  assert.equal(
    evaluateCareIntent({
      observation,
      settings: {},
      now: Date.parse("2026-12-11T12:00:00Z"),
    }).reason,
    "contact_disabled",
  );
  const settings = {
    proactiveContactEnabled: true,
    cooldownMs: 3600000,
    dailyLimit: 1,
    quietHours: { start: "22:00", end: "08:00" },
  };
  const now = Date.parse("2026-12-11T12:00:00Z");
  assert.equal(
    evaluateCareIntent({ observation, settings, now, existingIntents: [] })
      .create,
    true,
  );
  const previous = [
    {
      observationId: "old",
      ref: { sourceId: "source-b", sessionId: "s", messageId: "m" },
      status: "dispatched",
      createdAt: new Date(now - 2 * 3600000).toISOString(),
    },
  ];
  assert.equal(
    evaluateCareIntent({
      observation,
      settings,
      now,
      existingIntents: previous,
    }).reason,
    "daily_limit",
  );
  assert.equal(
    evaluateCareIntent({
      observation,
      settings,
      now: Date.parse("2026-12-11T23:00:00Z"),
      existingIntents: [],
    }).reason,
    "quiet_hours",
  );
});

test("emotion worker persists observations and only queues contact when explicitly enabled", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.ingest("source-a", userBatch("这次结果让我很挫败"));
  const worker = createEmotionWorker({
    store,
    now: () => Date.parse("2026-12-11T12:00:00Z"),
  });
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: false,
  });
  const observed = await worker.processOne();
  assert.equal(observed.status, "observed");
  assert.equal(store.listEmotionObservations().length, 1);
  assert.equal(store.listCareIntents().length, 0);
});

test("enabled worker deduplicates the same evidence and does not react to historical import", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  store.ingest("source-a", userBatch("这次结果让我很挫败"));
  const worker = createEmotionWorker({
    store,
    now: () => Date.parse("2026-12-11T12:00:00Z"),
  });
  const first = await worker.processOne();
  assert.equal(first.intent.reason, "emotion:distress:medium");
  assert.equal((await worker.processOne()).status, "idle");
  assert.equal(store.listEmotionObservations().length, 1);
  assert.equal(store.listCareIntents().length, 1);

  const old = userBatch("历史上的挫败", "old-user");
  old.messages[0].ingestionMode = "initial_sync";
  store.ingest("source-a", old);
  const oldResult = await worker.processOne();
  assert.equal(oldResult.reason, "not_eligible");
  assert.equal(store.listEmotionObservations().length, 1);
});

test("message revision and deletion invalidate private emotion data and pending care", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  store.ingest("source-a", userBatch("这次结果让我很挫败"));
  const worker = createEmotionWorker({
    store,
    now: () => Date.parse("2026-12-11T12:00:00Z"),
  });
  await worker.processOne();
  const revised = userBatch("已经解决了", "user-1");
  revised.messages[0].revision = "r2";
  store.ingest("source-a", revised);
  assert.equal(store.listEmotionObservations({ status: "active" }).length, 0);
  assert.equal(store.listCareIntents()[0].status, "cancelled");
  store.forgetConversation("source-a", "session-a");
  assert.equal(store.listEmotionObservations().length, 0);
  assert.equal(store.listCareIntents().length, 0);
});

test("care feedback is idempotent at the state boundary and incorrect feedback retracts the observation", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  store.ingest("source-a", userBatch("这次结果让我很挫败"));
  const worker = createEmotionWorker({
    store,
    now: () => Date.parse("2026-12-11T12:00:00Z"),
  });
  const result = await worker.processOne();
  const intent = store.provideCareFeedback({
    intentId: result.intent.id,
    feedback: "incorrect",
    expectedStatus: "queued",
  });
  assert.equal(intent.status, "cancelled");
  assert.equal(intent.feedback, "incorrect");
  assert.equal(store.listEmotionObservations({ status: "active" }).length, 0);
  assert.throws(
    () =>
      store.provideCareFeedback({
        intentId: intent.id,
        feedback: "helpful",
        expectedStatus: "queued",
      }),
    { code: "CONFLICT" },
  );
  assert.equal(
    store.provideCareFeedback({ intentId: intent.id, feedback: "incorrect" })
      .status,
    "cancelled",
  );
});

test("normalized settings never enable analysis or contact by accident", () => {
  const settings = normalizeCompanionSettings({
    analysisEnabled: "yes",
    proactiveContactEnabled: 1,
    dailyLimit: -1,
  });
  assert.equal(settings.analysisEnabled, false);
  assert.equal(settings.proactiveContactEnabled, false);
  assert.equal(settings.dailyLimit, 3);
  assert.equal(
    analyzeEmotionWithKeywords({
      message: { role: "user", text: "我有点焦虑" },
      keywordRules: settings.keywordRules,
    }).signal,
    "distress",
  );
});
