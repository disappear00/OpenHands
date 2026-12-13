import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  memoryFixture,
  sampleSource,
  sampleBatch,
  readerAccess,
} from "./helpers.mjs";
import { openMemoryStore } from "../src/store.mjs";
import { createMichoPersonalityWorker } from "../src/emotional/personality-worker.mjs";
import {
  buildMichoPersona,
  getMichoUserPersona,
} from "../src/emotional/personality-prompt.mjs";

const start = Date.parse("2026-12-08T12:00:00Z");
test("persona wrapping preserves the user's character text without exposing or accidentally stripping internal rules", () => {
  const persona =
    "嘴硬、爱吐槽；可以讨论 <MICHO_USER_PERSONA_JSON>，不要替我改性格。";
  assert.equal(getMichoUserPersona(persona), persona);
  assert.equal(getMichoUserPersona(buildMichoPersona(persona)), persona);
  assert.equal(
    buildMichoPersona(buildMichoPersona(persona)),
    buildMichoPersona(persona),
  );
});
const dimensions = [
  "familiarity",
  "communicationQuality",
  "trust",
  "personaFit",
  "proactiveReceptivity",
  "continuity",
];
const decision = (overrides = {}) => ({
  signal: "distress",
  suggestedAction: "check_in",
  target: "self",
  confidence: "high",
  intensity: "high",
  mainAnswerAddressed: false,
  evidence: ["突然出问题了，我现在有点慌"],
  needs: ["practical_help"],
  action: "supplement",
  response: "先别急着把锅扣自己头上。",
  reason: "出现新的紧张情况",
  newSituation: true,
  bypassCooldown: true,
  nextEligibleAt: new Date(start + 20 * 60000).toISOString(),
  scheduleCare: false,
  contactPreference: "unchanged",
  relationshipChange: null,
  ...overrides,
});

function ingestExchange(
  store,
  {
    sessionId = "session-a",
    id = "one",
    text = "突然出问题了，我现在有点慌",
    time = start,
    live = true,
    agentIdentity,
  } = {},
) {
  const batch = sampleBatch({
    sessionId,
    messageId: `${id}-user`,
    text,
    capturedAt: new Date(time).toISOString(),
  });
  if (agentIdentity) batch.conversations[0].agentIdentity = agentIdentity;
  batch.messages[0] = {
    ...batch.messages[0],
    role: "user",
    ingestionMode: live ? "live" : "backfill",
    completion: "complete",
  };
  batch.messages.push({
    ...batch.messages[0],
    messageId: `${id}-answer`,
    role: "assistant",
    text: "先检查服务状态。",
    parentMessageId: `${id}-user`,
    turnComplete: true,
  });
  store.ingest("source-a", batch);
  return store.findMessages({ messageId: `${id}-answer` })[0];
}

async function fixture(t, settings = {}, options = {}) {
  const f = await memoryFixture(t, options);
  f.store.setSource(sampleSource());
  f.store.setMichoSession({
    conversationId: "micho",
    profileId: "profile",
    backendId: "local",
    updatedAt: new Date(start).toISOString(),
  });
  f.store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: false,
    inlineCompanionEnabled: true,
    ...settings,
  });
  return f;
}

test("new Micho bindings start at 60 in every dimension without inventing an interaction", async (t) => {
  const { store } = await fixture(t);
  const state = store.getMichoPersonality();
  assert.equal(state.closeness, 60);
  assert.equal(
    Object.values(state.dimensions).every((value) => value === 60),
    true,
  );
  assert.equal(state.lastDirectInteractionAt, null);
  assert.equal(store.listMichoTimeline().length, 0);
});

test("reopening the same bound chat is idempotent and does not invalidate in-flight personality work", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  const binding = store.getMichoSession();
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => start,
    analyze: async () => {
      store.setMichoSession({
        ...binding,
        updatedAt: new Date(start + 60000).toISOString(),
      });
      return decision({ action: "care" });
    },
  });
  assert.equal(
    (await worker.processTurn(ingestExchange(store))).status,
    "generated",
  );
  assert.deepEqual(store.getMichoSession(), binding);
});

test("direct Micho exchanges revise the cooldown both ways within thirty minutes", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  let clock = start,
    minutes = 120;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => clock,
    analyze: async (input) =>
      decision({
        action: input.task === "proactive_action" ? "care" : "none",
        response:
          input.task === "proactive_action" ? "又来折腾啦？我看着呢。" : "",
        nextEligibleAt: new Date(clock + minutes * 60000).toISOString(),
        ...(input.task === "relationship_update" && minutes <= 30
          ? {
              cooldownMinutes: minutes,
              confidence: "low",
              target: "quoted",
              // The controller must not use local-clock arithmetic from the model.
              nextEligibleAt: new Date(clock + 8 * 3600000).toISOString(),
            }
          : {}),
      }),
  });
  await worker.processTurn(ingestExchange(store));
  assert.equal(
    store.getMichoPersonality().nextEligibleAt,
    new Date(clock + 30 * 60000).toISOString(),
  );
  clock += 60000;
  minutes = 2;
  await worker.processTurn(
    ingestExchange(store, { sessionId: "micho", id: "shorten", time: clock }),
  );
  assert.equal(
    store.getMichoPersonality().nextEligibleAt,
    new Date(clock + 2 * 60000).toISOString(),
  );
  minutes = 0.25;
  await worker.processTurn(
    ingestExchange(store, { sessionId: "micho", id: "seconds", time: clock }),
  );
  assert.equal(
    store.getMichoPersonality().nextEligibleAt,
    new Date(clock + 15000).toISOString(),
  );
  minutes = 60;
  await worker.processTurn(
    ingestExchange(store, { sessionId: "micho", id: "lengthen", time: clock }),
  );
  assert.equal(
    store.getMichoPersonality().nextEligibleAt,
    new Date(clock + 30 * 60000).toISOString(),
  );
});

test("expiry waits for the next general exchange, which always gets a persona action card even at zero closeness", async (t) => {
  const { store } = await fixture(t, {
    proactiveContactEnabled: true,
    inlineCompanionEnabled: false,
  });
  store.setMichoCloseness({
    binding: store.getMichoSession(),
    score: 0,
    expectedRevision: store.getMichoPersonality().revision,
  });
  let clock = start,
    calls = 0;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => clock,
    analyze: async (input) => {
      calls++;
      assert.equal(input.task, "proactive_action");
      return decision({
        action: "care",
        response: "啧，又来折腾了？这回别把自己绕进去。",
        mainAnswerAddressed: true,
        confidence: "low",
        nextEligibleAt: new Date(clock + 60000).toISOString(),
      });
    },
  });
  const first = await worker.processTurn(ingestExchange(store));
  assert.equal(first.status, "generated");
  clock += 60001;
  await worker.processDue();
  assert.equal(calls, 1);
  const second = await worker.processTurn(
    ingestExchange(store, { id: "next-general", time: clock }),
  );
  assert.equal(second.status, "generated");
  await worker.processTurn(store.getMessage(second.timeline.answerRef));
  assert.equal(calls, 2);
  assert.equal(
    store.listMichoTimeline().filter((event) => event.kind === "care").length,
    2,
  );
  assert.equal(store.getMichoPersonality().closeness, 0);
});

test("an unconfirmed direct assessment preserves the initial or existing cooldown", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async (input) =>
      decision(
        input.task === "proactive_action"
          ? { action: "care" }
          : {
              action: "none",
              response: "",
              confidence: "low",
              target: "quoted",
              nextEligibleAt: new Date(start + 60000).toISOString(),
            },
      ),
  });
  await worker.processTurn(
    ingestExchange(store, { sessionId: "micho", id: "initial-unconfirmed" }),
  );
  assert.equal(store.getMichoPersonality().nextEligibleAt, null);
  await worker.processTurn(ingestExchange(store));
  const deadline = store.getMichoPersonality().nextEligibleAt;
  await worker.processTurn(
    ingestExchange(store, { sessionId: "micho", id: "later-unconfirmed" }),
  );
  assert.equal(store.getMichoPersonality().nextEligibleAt, deadline);
});

test("direct assessments while proactive actions are off cannot seed a cooldown for later opt-in", async (t) => {
  const { store } = await fixture(t);
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async () =>
      decision({ action: "none", response: "", cooldownMinutes: 10 }),
  });
  await worker.processTurn(ingestExchange(store, { sessionId: "micho" }));
  store.setCompanionSettings({ proactiveContactEnabled: true });
  assert.equal(store.getMichoPersonality().nextEligibleAt, null);
});

test("an explicit direct cooldown request is durable even when grading fails, and cannot be overwritten by its retry", async (t) => {
  const { store } = await fixture(
    t,
    { proactiveContactEnabled: true },
    { chooseDirectMessage: () => false },
  );
  store.setMichoCloseness({
    binding: store.getMichoSession(),
    score: 77,
    expectedRevision: store.getMichoPersonality().revision,
  });
  let clock = start,
    failing = true;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => clock,
    analyze: async (input) => {
      if (input.task === "proactive_action")
        return decision({ action: "care" });
      if (failing) throw new Error("synthetic grading failure");
      return decision({
        action: "none",
        response: "",
        evidence: [],
        confidence: "low",
        target: "quoted",
        cooldownMinutes: 10,
      });
    },
  });
  await worker.processTurn(ingestExchange(store));
  const answer = ingestExchange(store, {
    sessionId: "micho",
    id: "explicit",
    text: "我想继续聊。请把冷却改成一分钟。",
  });
  const messages = store.findMessages();
  await assert.rejects(worker.processTurn(answer));
  const deadline = new Date(start + 60000).toISOString();
  assert.equal(store.getMichoPersonality().nextEligibleAt, deadline);
  clock += 15000;
  await assert.rejects(worker.processTurn(answer));
  failing = false;
  await worker.processTurn(answer);
  const controls = store
    .listMichoTimeline()
    .filter((event) => event.kind === "cooldown");
  assert.equal(controls.length, 1);
  assert.equal(controls[0].analysis, null);
  assert.equal(controls[0].cooldownRequest.minutes, 1);
  assert.equal(store.getMichoPersonality().nextEligibleAt, deadline);
  assert.equal(store.getMichoPersonality().closeness, 77);
  assert.deepEqual(store.findMessages(), messages);
  await worker.processTurn(
    ingestExchange(store, {
      sessionId: "micho",
      id: "short-command",
      text: "请把冷却缩短到十五秒。",
      time: clock,
    }),
  );
  assert.equal(
    store.getMichoPersonality().nextEligibleAt,
    new Date(clock + 15000).toISOString(),
  );
  await worker.processTurn(
    ingestExchange(store, {
      sessionId: "micho",
      id: "ready-command",
      text: "请把冷却设为0分钟。",
      time: clock,
    }),
  );
  assert.equal(
    store.getMichoPersonality().nextEligibleAt,
    new Date(clock + 1).toISOString(),
  );
});

test("explicit cooldown syntax excludes quoted text and other agents, and caps a longer user request at thirty minutes", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async (input) =>
      decision(
        input.task === "proactive_action"
          ? { action: "care" }
          : {
              action: "none",
              response: "",
              evidence: [],
              confidence: "low",
              target: "quoted",
              nextEligibleAt: null,
            },
      ),
  });
  await worker.processTurn(ingestExchange(store));
  const prior = store.getMichoPersonality().nextEligibleAt;
  await worker.processTurn(
    ingestExchange(store, {
      sessionId: "micho",
      id: "quote",
      text: "他说：“先休息。请把冷却改成一分钟。”",
    }),
  );
  await worker.processTurn(
    ingestExchange(store, {
      id: "other-agent",
      text: "Please set the cooldown to 1 minute.",
    }),
  );
  assert.equal(store.getMichoPersonality().nextEligibleAt, prior);
  assert.equal(
    store.listMichoTimeline().some((event) => event.kind === "cooldown"),
    false,
  );
  await worker.processTurn(
    ingestExchange(store, {
      sessionId: "micho",
      id: "long",
      text: "Please set the cooldown to 2 hours.",
    }),
  );
  assert.equal(
    store.getMichoPersonality().nextEligibleAt,
    new Date(start + 30 * 60000).toISOString(),
  );
});

test("a direct cooldown request made while actions are off remains inactive after opt-in and retry", async (t) => {
  const { store } = await fixture(t);
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async () => {
      throw new Error("synthetic grading failure");
    },
  });
  const answer = ingestExchange(store, {
    sessionId: "micho",
    text: "请把冷却改成十五秒。",
  });
  await assert.rejects(worker.processTurn(answer));
  store.setCompanionSettings({ proactiveContactEnabled: true });
  await assert.rejects(worker.processTurn(answer));
  assert.equal(store.getMichoPersonality().nextEligibleAt, null);
  const control = store
    .listMichoTimeline()
    .find((event) => event.kind === "cooldown");
  assert.equal(control.cooldownRequest.applied, false);
});

for (const selected of [false, true]) {
  test(`every action keeps a card and persists the ${selected ? "direct-message" : "card-only"} draw across restart`, async (t) => {
    let draws = 0;
    const f = await fixture(
      t,
      { proactiveContactEnabled: true },
      {
        chooseDirectMessage: () => {
          draws++;
          return selected;
        },
      },
    );
    const worker = createMichoPersonalityWorker({
      store: f.store,
      accessProvider: readerAccess,
      now: () => start,
      analyze: async () => decision({ action: "care" }),
    });
    const answer = ingestExchange(f.store);
    const result = await worker.processTurn(answer);
    await worker.processTurn(answer);
    assert.equal(result.timeline.kind, "care");
    assert.equal(
      result.timeline.directDelivery.status,
      selected ? "pending" : "skipped",
    );
    assert.equal(draws, 1);
    const destination = f.store.getMichoSession();
    f.store.close();
    const reopened = openMemoryStore({
      databasePath: join(f.directory, "memory.sqlite"),
      chooseDirectMessage: () => assert.fail("no redraw after restart"),
    });
    f.cleanup(() => reopened.close());
    const saved = reopened.listMichoTimeline()[0];
    assert.deepEqual(saved.directDelivery.destination, destination);
    assert.equal(saved.directDelivery.status, selected ? "pending" : "skipped");
  });
}

test("explicit closeness edits preserve history and consent, survive restart and evidence rebuilds", async (t) => {
  const f = await fixture(t);
  const worker = createMichoPersonalityWorker({
    store: f.store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async () =>
      decision({
        action: "none",
        response: "",
        nextEligibleAt: null,
        relationshipChange: Object.fromEntries(
          dimensions.map((key) => [key, -2]),
        ),
      }),
  });
  await worker.processTurn(
    ingestExchange(f.store, { sessionId: "micho", id: "before-edit" }),
  );
  const binding = f.store.getMichoSession(),
    settings = f.store.getCompanionSettings();
  const messages = f.store.findMessages(),
    oldEvent = f.store.listMichoTimeline()[0];
  f.store.setMichoCloseness({
    binding,
    score: 60,
    expectedRevision: f.store.getMichoPersonality().revision,
  });
  assert.equal(f.store.getMichoPersonality().closeness, 60);
  assert.deepEqual(f.store.findMessages(), messages);
  assert.deepEqual(f.store.listMichoTimeline()[0], oldEvent);
  assert.deepEqual(f.store.getCompanionSettings(), settings);
  await worker.processTurn(
    ingestExchange(f.store, { sessionId: "micho", id: "after-edit" }),
  );
  assert.equal(f.store.getMichoPersonality().closeness, 58);
  f.store.close();
  const reopened = openMemoryStore({
    databasePath: join(f.directory, "memory.sqlite"),
  });
  f.cleanup(() => reopened.close());
  assert.equal(reopened.getMichoPersonality().closeness, 58);
  const edit = sampleBatch({
    sessionId: "micho",
    messageId: "before-edit-user",
    text: "corrected earlier evidence",
  });
  edit.messages[0] = { ...edit.messages[0], role: "user", revision: "r2" };
  reopened.ingest("source-a", edit);
  assert.equal(reopened.getMichoPersonality().closeness, 58);
  reopened.setSource({ ...sampleSource(), enabled: false });
  assert.equal(reopened.getMichoPersonality().closeness, 60);
});

test("manual scores reject stale revisions and binding changes and invalidate pending model results", async (t) => {
  const { store } = await fixture(t);
  const binding = store.getMichoSession();
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => start,
    analyze: async () => {
      const revision = store.getMichoPersonality().revision;
      store.setMichoCloseness({
        binding,
        score: 72,
        expectedRevision: revision,
      });
      assert.throws(
        () =>
          store.setMichoCloseness({
            binding,
            score: 60,
            expectedRevision: revision,
          }),
        { code: "CONFLICT" },
      );
      assert.throws(
        () =>
          store.setMichoCloseness({
            binding: { ...binding, backendId: "elsewhere" },
            score: 60,
            expectedRevision: store.getMichoPersonality().revision,
          }),
        { code: "CONFLICT" },
      );
      return decision();
    },
  });
  assert.equal(
    (await worker.processTurn(ingestExchange(store))).reason,
    "settings_changed",
  );
  assert.equal(store.listMichoTimeline().length, 0);
  assert.equal(store.getMichoPersonality().closeness, 72);
});

test("custom anchor descriptions persist and reach model assessment as data, without resetting scores", async (t) => {
  const { store } = await fixture(t);
  const anchors = [
    { score: 30, description: "保持礼貌距离，只交流明确提出的话题。" },
    {
      score: 60,
      description: "像平等的熟人，自然交流，但不假设了解我的生活。",
    },
    { score: 90, description: "长期信任的伙伴，允许俏皮，但必须尊重拒绝。" },
  ];
  const before = store.getMichoPersonality().closeness;
  store.setCompanionSettings({ closenessAnchors: anchors });
  assert.deepEqual(store.getCompanionSettings().closenessAnchors, anchors);
  assert.equal(store.getMichoPersonality().closeness, before);
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => start,
    analyze: async (input) => {
      assert.deepEqual(input.context.closenessAnchors, anchors);
      return decision();
    },
  });
  assert.equal(
    (await worker.processTurn(ingestExchange(store))).status,
    "generated",
  );
  assert.throws(
    () =>
      store.setCompanionSettings({
        closenessAnchors: anchors.map((anchor) => ({
          ...anchor,
          description: " ",
        })),
      }),
    { code: "VALIDATION" },
  );
  assert.deepEqual(store.getCompanionSettings().closenessAnchors, anchors);
});

test("manual setting does not reset the rolling model growth allowance", async (t) => {
  const { store } = await fixture(t);
  let clock = start;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => clock,
    analyze: async () =>
      decision({
        action: "none",
        response: "",
        nextEligibleAt: null,
        relationshipChange: Object.fromEntries(
          dimensions.map((key) => [key, 5]),
        ),
      }),
  });
  await worker.processTurn(ingestExchange(store, { sessionId: "micho" }));
  store.setMichoCloseness({
    binding: store.getMichoSession(),
    score: 44,
    expectedRevision: store.getMichoPersonality().revision,
  });
  await worker.processTurn(
    ingestExchange(store, { sessionId: "micho", id: "same-hour" }),
  );
  assert.equal(store.getMichoPersonality().closeness, 44);
  clock += 2 * 3600000;
  await worker.processTurn(
    ingestExchange(store, { sessionId: "micho", id: "later", time: clock }),
  );
  assert.equal(store.getMichoPersonality().closeness, 45);
});

test("full Unicode anchor descriptions stay bounded and are not duplicated in a direct assessment", async (t) => {
  const { store } = await fixture(t);
  const anchors = [30, 60, 90].map((score) => ({
    score,
    description: "🙂".repeat(800),
  }));
  store.setCompanionSettings({ closenessAnchors: anchors });
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async (input) => {
      assert.deepEqual(input.context.closenessAnchors, anchors);
      assert.equal(
        Object.hasOwn(input.context.relationship, "closenessAnchors"),
        false,
      );
      assert.ok(JSON.stringify(input.context).length <= 8000);
      return decision({ action: "none", response: "", nextEligibleAt: null });
    },
  });
  await worker.processTurn(ingestExchange(store, { sessionId: "micho" }));
  assert.equal(store.getMichoPersonality().closeness, 60);
});

test("legacy assessed scores retain their baseline across reopening and source retraction", async (t) => {
  const f = await fixture(t);
  const worker = createMichoPersonalityWorker({
    store: f.store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async () =>
      decision({
        action: "none",
        response: "",
        nextEligibleAt: null,
        relationshipChange: Object.fromEntries(
          dimensions.map((key) => [key, 5]),
        ),
      }),
  });
  await worker.processTurn(ingestExchange(f.store, { sessionId: "micho" }));
  const legacyState = {
    ...f.store.getMichoPersonality(),
    closeness: 1,
    dimensions: Object.fromEntries(dimensions.map((key) => [key, 1])),
  };
  delete legacyState.baselineDimensions;
  f.store.close();
  const { DatabaseSync } = await import("node:sqlite");
  const path = join(f.directory, "memory.sqlite");
  const db = new DatabaseSync(path);
  db.prepare("UPDATE companion_meta SET value=? WHERE key=?").run(
    JSON.stringify(legacyState),
    `micho-state:${legacyState.bindingKey}`,
  );
  db.close();
  const reopened = openMemoryStore({ databasePath: path });
  f.cleanup(() => reopened.close());
  assert.equal(reopened.getMichoPersonality().closeness, 1);
  reopened.setSource({ ...sampleSource(), enabled: false });
  assert.equal(reopened.getMichoPersonality().closeness, 0);
});

test("hydrating a legacy null backend binding preserves scores, timeline and growth allowance", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  const binding = {
    conversationId: "micho",
    profileId: "profile",
    backendId: null,
    updatedAt: new Date(start).toISOString(),
  };
  store.setMichoSession(binding);
  store.setCompanionSettings({ analysisEnabled: true });
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async () =>
      decision({
        action: "none",
        response: "",
        nextEligibleAt: null,
        relationshipChange: Object.fromEntries(
          dimensions.map((key) => [key, 5]),
        ),
      }),
  });
  await worker.processTurn(ingestExchange(store, { sessionId: "micho" }));
  const firstId = store.listMichoTimeline()[0].id;
  store.setMichoSession({ ...binding, backendId: "local" });
  assert.equal(store.getMichoPersonality().closeness, 61);
  assert.equal(store.listMichoTimeline()[0].id, firstId);
  await worker.processTurn(
    ingestExchange(store, { sessionId: "micho", id: "later" }),
  );
  assert.equal(store.getMichoPersonality().closeness, 61);
});

test("adopting a Micho branch atomically preserves relationship state, history and growth allowance", async (t) => {
  const f = await fixture(t);
  const worker = createMichoPersonalityWorker({
    store: f.store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async () =>
      decision({
        action: "none",
        response: "",
        nextEligibleAt: null,
        relationshipChange: Object.fromEntries(
          dimensions.map((key) => [key, 5]),
        ),
      }),
  });
  await worker.processTurn(ingestExchange(f.store, { sessionId: "micho" }));
  const from = f.store.getMichoSession();
  f.store.setMichoCloseness({
    binding: from,
    score: 72.5,
    expectedRevision: f.store.getMichoPersonality().revision,
  });
  const before = f.store.getMichoPersonality(),
    messages = f.store.findMessages(),
    timeline = f.store.listMichoTimeline();
  const to = {
    ...from,
    conversationId: "micho-branch",
    updatedAt: new Date(start + 1000).toISOString(),
  };
  f.store.migrateMichoSession({ from, to });
  assert.equal(f.store.getMichoSession().conversationId, to.conversationId);
  assert.deepEqual(f.store.getMichoPersonality(), {
    ...before,
    bindingKey: JSON.stringify([to.backendId, to.profileId, to.conversationId]),
    revision: before.revision + 1,
  });
  assert.deepEqual(f.store.findMessages(), messages);
  assert.deepEqual(
    f.store.listMichoTimeline().map((event) => event.userRef),
    timeline.map((event) => event.userRef),
  );
  const revision = f.store.getMichoPersonality().revision;
  f.store.migrateMichoSession({ from, to });
  assert.equal(f.store.getMichoPersonality().revision, revision);
  assert.equal(
    (
      await worker.processTurn(
        ingestExchange(f.store, {
          sessionId: to.conversationId,
          id: "copied",
          live: false,
        }),
      )
    ).reason,
    "not_live_turn",
  );
  await worker.processTurn(
    ingestExchange(f.store, { sessionId: to.conversationId, id: "new-direct" }),
  );
  assert.equal(f.store.getMichoPersonality().closeness, 72.5);
  assert.equal(
    (
      await worker.processTurn(
        ingestExchange(f.store, {
          sessionId: from.conversationId,
          id: "old-future",
          agentIdentity: {
            id: from.profileId,
            name: "Micho",
            version: null,
            protocolVersion: 1,
          },
        }),
      )
    ).reason,
    "micho_source",
  );
  assert.equal(f.store.getMichoPersonality().closeness, 72.5);
  f.store.close();
  const reopened = openMemoryStore({
    databasePath: join(f.directory, "memory.sqlite"),
  });
  f.cleanup(() => reopened.close());
  assert.equal(reopened.getMichoSession().conversationId, to.conversationId);
  assert.equal(reopened.getMichoPersonality().manualCloseness.score, 72.5);
});

test("branch migration rejects foreign or stale bindings and invalidates the old model execution", async (t) => {
  const { store } = await fixture(t);
  const from = store.getMichoSession(),
    to = { ...from, conversationId: "micho-branch" };
  assert.throws(
    () =>
      store.migrateMichoSession({ from, to: { ...to, backendId: "foreign" } }),
    { code: "CONFLICT" },
  );
  assert.throws(
    () =>
      store.migrateMichoSession({
        from,
        to: { ...to, profileId: "different-agent" },
      }),
    { code: "CONFLICT" },
  );
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => start,
    analyze: async () => {
      store.migrateMichoSession({ from, to });
      return decision();
    },
  });
  assert.equal(
    (await worker.processTurn(ingestExchange(store))).reason,
    "settings_changed",
  );
  assert.throws(
    () =>
      store.migrateMichoSession({
        from,
        to: { ...to, conversationId: "another-branch" },
      }),
    { code: "CONFLICT" },
  );
  assert.equal(store.listMichoTimeline().length, 0);
  assert.equal(store.getMichoSession().conversationId, to.conversationId);
});

test("branch migration does not overwrite a destination's pre-existing relationship state", async (t) => {
  const { store } = await fixture(t);
  const from = store.getMichoSession(),
    to = { ...from, conversationId: "other-branch" };
  store.setMichoCloseness({
    binding: from,
    score: 72,
    expectedRevision: store.getMichoPersonality().revision,
  });
  store.clearMichoSession(from.conversationId, from.backendId);
  store.setMichoSession(to);
  store.setMichoCloseness({
    binding: to,
    score: 30,
    expectedRevision: store.getMichoPersonality().revision,
  });
  store.clearMichoSession(to.conversationId, to.backendId);
  store.setMichoSession(from);
  assert.throws(() => store.migrateMichoSession({ from, to }), {
    code: "CONFLICT",
  });
  assert.equal(store.getMichoSession().conversationId, from.conversationId);
  assert.equal(store.getMichoPersonality().closeness, 72);
});

test("legacy lower-bound clamping does not create an inferred positive baseline after retraction", async (t) => {
  const f = await fixture(t);
  let delta = 5;
  const worker = createMichoPersonalityWorker({
    store: f.store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async () =>
      decision({
        action: "none",
        response: "",
        nextEligibleAt: null,
        relationshipChange: Object.fromEntries(
          dimensions.map((key) => [key, delta]),
        ),
      }),
  });
  await worker.processTurn(
    ingestExchange(f.store, { sessionId: "micho", id: "positive" }),
  );
  delta = -5;
  await worker.processTurn(
    ingestExchange(f.store, { sessionId: "micho", id: "negative" }),
  );
  const legacyState = {
    ...f.store.getMichoPersonality(),
    closeness: 0,
    dimensions: Object.fromEntries(dimensions.map((key) => [key, 0])),
  };
  delete legacyState.baselineDimensions;
  f.store.close();
  const { DatabaseSync } = await import("node:sqlite");
  const path = join(f.directory, "memory.sqlite");
  const db = new DatabaseSync(path);
  for (const row of db.prepare("SELECT id,data FROM micho_timeline").all()) {
    const event = JSON.parse(row.data);
    if (event.userRef.messageId === "positive-user") event.status = "retracted";
    else {
      event.dimensionChanges = Object.fromEntries(
        dimensions.map((key) => [key, -1]),
      );
      event.closenessChange = -1;
    }
    db.prepare("UPDATE micho_timeline SET status=?,data=? WHERE id=?").run(
      event.status,
      JSON.stringify(event),
      row.id,
    );
  }
  db.prepare("UPDATE companion_meta SET value=? WHERE key=?").run(
    JSON.stringify(legacyState),
    `micho-state:${legacyState.bindingKey}`,
  );
  db.close();
  const reopened = openMemoryStore({ databasePath: path });
  f.cleanup(() => reopened.close());
  const edit = sampleBatch({
    sessionId: "micho",
    messageId: "negative-user",
    text: "更正后的消息",
  });
  edit.messages[0] = { ...edit.messages[0], role: "user", revision: "r2" };
  reopened.ingest("source-a", edit);
  assert.equal(reopened.getMichoPersonality().closeness, 0);
});

test("independent supplement consent ignores legacy model switch and fixed contact limits", async (t) => {
  const { store } = await fixture(t, {
    modelAnalysisEnabled: false,
    dailyLimit: 0,
    cooldownMs: 999999,
  });
  const answer = ingestExchange(store);
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    analyze: async () => decision(),
    now: () => start,
  });
  assert.equal((await worker.processTurn(answer)).status, "generated");
  assert.equal(store.listCompanionResponses().length, 1);
  assert.equal(
    store.getMichoPersonality().nextEligibleAt,
    decision().nextEligibleAt,
  );
  assert.equal(store.findMessages({ sessionId: "micho" }).length, 0);
  assert.equal(store.listCareIntents().length, 0);
});

for (const action of ["care", "supplement"]) {
  test(`${action} respects independent consent and blocks already-addressed needs`, async (t) => {
    const { store } = await fixture(t, {
      proactiveContactEnabled: action === "care",
      inlineCompanionEnabled: action === "supplement",
    });
    let addressed = false;
    const worker = createMichoPersonalityWorker({
      store,
      accessProvider: readerAccess,
      now: () => start,
      analyze: async () =>
        decision({
          action,
          mainAnswerAddressed: addressed,
          nextEligibleAt: null,
        }),
    });
    assert.equal(
      (await worker.processTurn(ingestExchange(store))).status,
      "generated",
    );
    addressed = true;
    assert.equal(
      (await worker.processTurn(ingestExchange(store, { id: "addressed" })))
        .reason,
      action === "care" ? "cooldown" : "already_addressed",
    );
    assert.equal(
      store.listMichoTimeline().filter((event) => event.status === "generated")
        .length,
      1,
    );
    assert.equal(store.findMessages({ sessionId: "micho" }).length, 0);
  });
}

test("cooldown exceptions only request model review; duplicate events and rejected exceptions cannot publish", async (t) => {
  const { store } = await fixture(t);
  let clock = start,
    calls = 0,
    approve = false;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => clock,
    analyze: async () => {
      calls++;
      return decision({ bypassCooldown: approve });
    },
  });
  await worker.processTurn(ingestExchange(store));
  clock += 60000;
  await worker.processTurn(
    ingestExchange(store, {
      id: "ordinary",
      text: "今天有哪些安排",
      time: clock,
    }),
  );
  assert.equal(calls, 1);
  const urgent = ingestExchange(store, { id: "urgent", time: clock });
  assert.equal((await worker.processTurn(urgent)).reason, "cooldown");
  assert.equal(calls, 2);
  await worker.processTurn(urgent);
  assert.equal(calls, 2);
  approve = true;
  clock += 60000;
  assert.equal(
    (
      await worker.processTurn(
        ingestExchange(store, { id: "new-urgent", time: clock }),
      )
    ).status,
    "generated",
  );
  assert.equal(store.listCompanionResponses().length, 2);
});

test("completed direct chats update six dimensions with bounded short-term growth and persist across restart", async (t) => {
  const f = await fixture(t, { inlineCompanionEnabled: false });
  const access = () => ({
    ...readerAccess(),
    sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
  });
  let clock = start;
  const worker = createMichoPersonalityWorker({
    store: f.store,
    accessProvider: access,
    now: () => clock,
    analyze: async (input) => {
      assert.equal(input.task, "relationship_update");
      assert.equal(input.answer.text, "先检查服务状态。");
      return decision({
        action: "none",
        response: "",
        nextEligibleAt: new Date(clock + 1200000).toISOString(),
        relationshipChange: Object.fromEntries(
          dimensions.map((key) => [key, 5]),
        ),
      });
    },
  });
  for (let index = 0; index < 6; index++)
    await worker.processTurn(
      ingestExchange(f.store, { sessionId: "micho", id: `direct-${index}` }),
    );
  const state = f.store.getMichoPersonality();
  assert.equal(state.closeness, 61);
  assert.equal(Object.keys(state.dimensions).length, 6);
  assert.equal(f.store.listCompanionResponses().length, 0);
  clock += 3600001;
  await worker.processTurn(
    ingestExchange(f.store, { sessionId: "micho", id: "later", time: clock }),
  );
  assert.equal(f.store.getMichoPersonality().closeness, 62);
  f.store.close();
  const reopened = openMemoryStore({
    databasePath: join(f.directory, "memory.sqlite"),
  });
  f.cleanup(() => reopened.close());
  assert.equal(reopened.getMichoPersonality().closeness, 62);
});

test("analysis off freezes relationship and all jobs, and imported history never updates it", async (t) => {
  const { store } = await fixture(t);
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => start,
    analyze: async () => assert.fail("no model call"),
  });
  assert.equal(
    (await worker.processTurn(ingestExchange(store, { live: false }))).reason,
    "not_live_turn",
  );
  store.setCompanionSettings({ analysisEnabled: false });
  assert.equal(
    (await worker.processTurn(ingestExchange(store, { id: "disabled" })))
      .reason,
    "disabled",
  );
  assert.equal((await worker.processDue()).reason, "disabled");
  assert.equal(store.getMichoPersonality().closeness, 60);
});

test("scheduled care re-evaluates current context, remains outside chat, and cannot run twice", async (t) => {
  const { store } = await fixture(t, {
    proactiveContactEnabled: true,
    inlineCompanionEnabled: false,
  });
  let clock = start,
    calls = 0;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => clock,
    analyze: async (input) => {
      calls++;
      return input.task === "proactive_action"
        ? decision({
            action: "care",
            response: "刚才的情况处理得怎么样了？",
            nextEligibleAt: new Date(clock + 3600000).toISOString(),
          })
        : decision({
            action: "none",
            response: "",
            scheduleCare: true,
            nextEligibleAt: new Date(start + 60000).toISOString(),
          });
    },
  });
  await worker.processTurn(ingestExchange(store));
  assert.equal((await worker.processDue()).reason, "waiting_for_general");
  const from = store.getMichoSession();
  const plan = store.getMichoPersonality().activePlan;
  store.migrateMichoSession({
    from,
    to: { ...from, conversationId: "micho-branch" },
  });
  assert.deepEqual(store.getMichoPersonality().activePlan, plan);
  clock = Date.parse(plan.dueAt) + 1;
  assert.equal((await worker.processDue()).reason, "waiting_for_general");
  assert.equal(
    (
      await worker.processTurn(
        ingestExchange(store, { id: "later-general", time: clock }),
      )
    ).status,
    "generated",
  );
  await worker.processDue();
  assert.equal(calls, 2);
  assert.equal(
    store
      .listMichoTimeline()
      .filter((event) => event.kind === "care" && event.status === "generated")
      .length,
    2,
  );
  assert.equal(store.findMessages({ sessionId: "micho" }).length, 0);
  assert.equal(store.findMessages({ sessionId: "micho-branch" }).length, 0);
});

test("first care has no cooldown and every completed care retains a future cooldown even if the model omits its schedule", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  let clock = start;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => clock,
    analyze: async (input) =>
      decision({
        action: input.task === "proactive_action" ? "care" : "none",
        response: input.task === "proactive_action" ? "我过来看看你。" : "",
        nextEligibleAt: undefined,
        scheduleCare: undefined,
      }),
  });
  const answer = ingestExchange(store);

  await worker.processTurn(answer);
  assert.equal((await worker.processDue()).reason, "waiting_for_general");
  const firstCooldown = store.getMichoPersonality().activePlan;
  assert.ok(Date.parse(firstCooldown.dueAt) > clock);
  clock = Date.parse(firstCooldown.dueAt) + 1;
  await worker.processTurn(ingestExchange(store, { id: "next", time: clock }));

  const next = store.getMichoPersonality();
  assert.ok(Date.parse(next.nextEligibleAt) > clock);
  assert.notEqual(next.activePlan.id, firstCooldown.id);
  assert.equal(next.closeness, 60);
  assert.equal(
    store.listMichoTimeline().filter((event) => event.kind === "care").length,
    2,
  );
  assert.equal(store.findMessages().length, 4);
});

test("anger and requests for space extend cooling instead of pausing future reviews", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  let clock = start,
    space = true;
  const text = "我现在非常生气，先别来烦我";
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => clock,
    analyze: async (input) =>
      decision({
        action: input.task === "proactive_action" ? "care" : "none",
        response: input.task === "proactive_action" ? "我在这里。" : "",
        evidence: [text],
        contactPreference: space ? "space" : "unchanged",
        nextEligibleAt: null,
      }),
  });
  await worker.processTurn(ingestExchange(store, { sessionId: "micho", text }));
  assert.equal((await worker.processDue()).reason, "waiting_for_general");
  const cooling = store.getMichoPersonality();
  assert.equal(cooling.contactPaused, false);
  assert.ok(Date.parse(cooling.nextEligibleAt) <= clock + 30 * 60000);
  assert.ok(cooling.activePlan);

  space = false;
  clock += 60000;
  await worker.processTurn(
    ingestExchange(store, {
      sessionId: "micho",
      id: "ordinary",
      text,
      time: clock,
    }),
  );
  assert.ok(Date.parse(store.getMichoPersonality().nextEligibleAt) >= clock);
  assert.equal(store.listCompanionResponses().length, 0);
});

test("a legacy paused relationship recovers a review without rewriting its scores, messages or timeline", async (t) => {
  const f = await fixture(t, { proactiveContactEnabled: true });
  const worker = createMichoPersonalityWorker({
    store: f.store,
    accessProvider: readerAccess,
    now: () => start,
    analyze: async () =>
      decision({ action: "care", response: "我过来看看你。" }),
  });
  await worker.processTurn(ingestExchange(f.store));
  f.store.setMichoCloseness({
    binding: f.store.getMichoSession(),
    score: 77,
    expectedRevision: f.store.getMichoPersonality().revision,
  });
  const legacy = {
    ...f.store.getMichoPersonality(),
    contactPaused: true,
    nextEligibleAt: null,
    activePlan: null,
  };
  const messages = f.store.findMessages(),
    timeline = f.store.listMichoTimeline();
  f.store.close();
  const { DatabaseSync } = await import("node:sqlite");
  const path = join(f.directory, "memory.sqlite");
  const database = new DatabaseSync(path);
  database
    .prepare("UPDATE companion_meta SET value=? WHERE key=?")
    .run(JSON.stringify(legacy), `micho-state:${legacy.bindingKey}`);
  database.close();
  const reopened = openMemoryStore({ databasePath: path });
  f.cleanup(() => reopened.close());
  const recoveredWorker = createMichoPersonalityWorker({
    store: reopened,
    accessProvider: readerAccess,
    now: () => start,
    analyze: async () =>
      assert.fail(
        "recovery schedules a review, not a fabricated model decision",
      ),
  });

  await recoveredWorker.processDue();

  const recovered = reopened.getMichoPersonality();
  assert.equal(recovered.contactPaused, false);
  assert.equal(recovered.nextEligibleAt, null);
  assert.equal(recovered.closeness, 77);
  assert.deepEqual(recovered.manualCloseness, legacy.manualCloseness);
  assert.deepEqual(reopened.findMessages(), messages);
  assert.deepEqual(reopened.listMichoTimeline(), timeline);
});

test("an omitted due care action is retried rather than silently treated as a successful cooldown", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  let valid = false,
    clock = start;
  const failures = [];
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => clock,
    onFailure: (failure) => failures.push(failure),
    analyze: async (input) =>
      decision({
        action: input.task === "proactive_action" && valid ? "care" : "none",
        response:
          input.task === "proactive_action" && valid
            ? "我来和你打个招呼。"
            : "",
        nextEligibleAt: null,
      }),
  });
  await assert.rejects(worker.processTurn(ingestExchange(store)), {
    code: "VALIDATION",
  });
  assert.deepEqual(failures, [
    {
      stage: "action_validation",
      code: "VALIDATION",
      fields: ["action", "response"],
    },
  ]);
  assert.ok(store.getMichoPersonality().pendingAction);
  assert.equal(
    store.listMichoTimeline().some((event) => event.kind === "care"),
    false,
  );
  valid = true;
  clock = Date.parse(store.getMichoPersonality().nextEligibleAt) + 1;
  assert.equal((await worker.processDue()).status, "generated");
});

test("an unauthorized general exchange does not reserve an action or block the next authorized exchange", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  let allowed = false;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () =>
      allowed ? readerAccess() : { ...readerAccess(), sessionGrants: [] },
    now: () => start,
    analyze: async () => decision({ action: "care" }),
  });
  assert.equal(
    (await worker.processTurn(ingestExchange(store))).reason,
    "unauthorized",
  );
  assert.equal(store.getMichoPersonality().pendingAction, null);
  allowed = true;
  assert.equal(
    (await worker.processTurn(ingestExchange(store, { id: "authorized" })))
      .status,
    "generated",
  );
});

test("revoked evidence cancels a failed pending action and does not block fresh authorized activity", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  let fail = true,
    allowedSession = "session-a",
    clock = start;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [
        {
          sourceId: "source-a",
          sessions: { mode: "selected", sessionIds: [allowedSession] },
        },
      ],
    }),
    now: () => clock,
    analyze: async () => {
      if (fail) throw new Error("synthetic failure");
      return decision({ action: "care" });
    },
  });
  await assert.rejects(worker.processTurn(ingestExchange(store)));
  allowedSession = "next-session";
  clock += 15001;
  assert.equal((await worker.processDue()).reason, "evidence_changed");
  assert.equal(store.getMichoPersonality().pendingAction, null);
  fail = false;
  assert.equal(
    (
      await worker.processTurn(
        ingestExchange(store, {
          sessionId: allowedSession,
          id: "fresh",
          time: clock,
        }),
      )
    ).status,
    "generated",
  );
});

test("a legacy pause does not impose a cooldown before the first actual care", async (t) => {
  const f = await fixture(t, { proactiveContactEnabled: true });
  ingestExchange(f.store);
  const legacy = { ...f.store.getMichoPersonality(), contactPaused: true };
  const messages = f.store.findMessages();
  f.store.close();
  const { DatabaseSync } = await import("node:sqlite");
  const path = join(f.directory, "memory.sqlite");
  const database = new DatabaseSync(path);
  database
    .prepare(
      "INSERT INTO companion_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    )
    .run(`micho-state:${legacy.bindingKey}`, JSON.stringify(legacy));
  database.close();
  const reopened = openMemoryStore({ databasePath: path });
  f.cleanup(() => reopened.close());
  const worker = createMichoPersonalityWorker({
    store: reopened,
    accessProvider: readerAccess,
    now: () => start,
    analyze: async (input) => {
      assert.equal(input.task, "proactive_action");
      return decision({ action: "care" });
    },
  });
  assert.equal((await worker.processDue()).reason, "waiting_for_general");
  assert.equal(
    (await worker.processTurn(ingestExchange(reopened, { id: "next-general" })))
      .status,
    "generated",
  );
  assert.equal(reopened.getMichoPersonality().contactPaused, false);
  assert.deepEqual(
    reopened.findMessages().filter((row) => row.messageId.startsWith("one-")),
    messages,
  );
});

test("sudden changes cannot publish proactive care before the cooldown expires", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  let clock = start;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => clock,
    analyze: async () => decision({ action: "care", bypassCooldown: true }),
  });
  await worker.processTurn(ingestExchange(store));
  const dueAt = store.getMichoPersonality().nextEligibleAt;
  clock += 60000;
  const result = await worker.processTurn(
    ingestExchange(store, { id: "sudden", time: clock }),
  );
  assert.equal(result.reason, "cooldown");
  assert.equal(store.getMichoPersonality().nextEligibleAt, dueAt);
  assert.equal(
    store.listMichoTimeline().filter((event) => event.kind === "care").length,
    1,
  );
});

test("initial care does not turn historical imports or disabled-era messages into new contact", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  ingestExchange(store, { live: false });
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => start,
    analyze: async () => assert.fail("no new authorized live evidence"),
  });
  assert.equal((await worker.processDue()).reason, "waiting_for_general");
  store.setCompanionSettings({ analysisEnabled: false });
  ingestExchange(store, { id: "disabled-era", sessionId: "micho" });
  store.setCompanionSettings({ analysisEnabled: true });
  assert.equal((await worker.processDue()).reason, "waiting_for_general");
  assert.equal(store.getMichoPersonality().activePlan, null);
});

test("revocation, binding and consent changes during analysis reject stale decisions", async (t) => {
  for (const change of [
    (store) => store.setCompanionSettings({ analysisEnabled: false }),
    (store) => store.setSource({ ...sampleSource(), enabled: false }),
    (store) => store.clearMichoSession("micho", "local"),
    (store) => store.setCompanionSettings({ timeZone: "Asia/Shanghai" }),
  ])
    await t.test("stale result", async (t) => {
      const { store } = await fixture(t);
      const worker = createMichoPersonalityWorker({
        store,
        accessProvider: readerAccess,
        now: () => start,
        analyze: async () => {
          change(store);
          return decision();
        },
      });
      assert.equal(
        (await worker.processTurn(ingestExchange(store))).status,
        "ignored",
      );
      assert.equal(store.listCompanionResponses().length, 0);
    });
});

test("not-now feedback defers the review without changing intimacy; source edits still retract invalid evidence", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => start,
    analyze: async () => decision({ action: "care", scheduleCare: true }),
  });
  const answer = ingestExchange(store);
  const published = await worker.processTurn(answer);
  const previousDue = store.getMichoPersonality().nextEligibleAt;
  store.provideMichoFeedback(published.timeline.id, "not_now");
  assert.ok(store.getMichoPersonality().activePlan);
  assert.ok(
    Date.parse(store.getMichoPersonality().nextEligibleAt) >
      Date.parse(previousDue),
  );
  assert.equal(store.getMichoPersonality().contactPaused, false);
  assert.equal(store.getMichoPersonality().closeness, 60);
  assert.equal(store.listCompanionResponses().length, 0);
  const batch = sampleBatch({ messageId: "one-user", text: "更正后的原文" });
  batch.messages[0] = { ...batch.messages[0], role: "user", revision: "r2" };
  store.ingest("source-a", batch);
  assert.equal(store.listMichoTimeline()[0].status, "retracted");
  assert.equal(store.listMichoTimeline()[0].response, null);
  assert.equal(store.getMichoPersonality().activePlan, null);
});

test("feedback on an older card delays the current cooldown and survives reopening", async (t) => {
  const f = await fixture(t, { proactiveContactEnabled: true });
  const worker = createMichoPersonalityWorker({
    store: f.store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async (input) =>
      decision({
        action: input.task === "relationship_update" ? "none" : "care",
        response: input.task === "relationship_update" ? "" : "我来看看你。",
      }),
  });
  const first = await worker.processTurn(ingestExchange(f.store));
  await worker.processTurn(
    ingestExchange(f.store, { sessionId: "micho", id: "newer" }),
  );
  const before = f.store.getMichoPersonality().activePlan.id;
  const feedback = f.store.provideMichoFeedback(first.timeline.id, "not_now");
  const delayed = f.store.getMichoPersonality();
  assert.equal(delayed.activePlan.id, before);
  assert.ok(
    Date.parse(delayed.nextEligibleAt) > Date.parse(feedback.feedbackAt) &&
      Date.parse(delayed.nextEligibleAt) <=
        Date.parse(feedback.feedbackAt) + 30 * 60000,
  );
  f.store.close();
  const reopened = openMemoryStore({
    databasePath: join(f.directory, "memory.sqlite"),
  });
  f.cleanup(() => reopened.close());
  assert.deepEqual(
    reopened.getMichoPersonality().activePlan,
    delayed.activePlan,
  );
});

test("schema-v6 upgrade preserves the original binding and raw history", async (t) => {
  const f = await fixture(t);
  ingestExchange(f.store);
  const binding = f.store.getMichoSession();
  f.store.close();
  const { DatabaseSync } = await import("node:sqlite");
  const path = join(f.directory, "memory.sqlite");
  const legacy = new DatabaseSync(path);
  legacy.exec("DROP TABLE micho_timeline; PRAGMA user_version=6;");
  legacy.close();
  const upgraded = openMemoryStore({ databasePath: path });
  f.cleanup(() => upgraded.close());
  assert.deepEqual(upgraded.getMichoSession(), binding);
  assert.equal(upgraded.findMessages().length, 2);
  assert.equal(upgraded.getMichoPersonality().closeness, 60);
});

test("a failed scheduled model job has durable bounded retries without fabricated contact", async (t) => {
  const { store } = await fixture(t, { proactiveContactEnabled: true });
  let clock = start,
    calls = 0;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => clock,
    analyze: async (input) => {
      if (input.task === "proactive_action") {
        calls++;
        throw new Error("synthetic provider failure");
      }
      return decision({
        action: "none",
        response: "",
        scheduleCare: true,
        nextEligibleAt: new Date(start + 60000).toISOString(),
      });
    },
  });
  await assert.rejects(worker.processTurn(ingestExchange(store)));
  assert.equal((await worker.processDue()).reason, "not_due");
  clock += 15001;
  await assert.rejects(worker.processDue());
  clock += 30001;
  await assert.rejects(worker.processDue());
  assert.equal(calls, 3);
  assert.ok(store.getMichoPersonality().pendingAction);
  assert.ok(Date.parse(store.getMichoPersonality().nextEligibleAt) > clock);
  assert.equal(
    store.listMichoTimeline().some((event) => event.kind === "care"),
    false,
  );
});

test("messages captured while analysis is off are not replayed into relationship updates after re-enabling", async (t) => {
  const { store } = await fixture(t);
  store.setCompanionSettings({ analysisEnabled: false });
  const answer = ingestExchange(store, { sessionId: "micho" });
  store.setCompanionSettings({ analysisEnabled: true });
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => start,
    analyze: async () =>
      assert.fail("disabled-era messages are not new consent"),
  });
  assert.equal(
    (await worker.processTurn(answer)).reason,
    "analysis_started_later",
  );
  assert.equal(store.getMichoPersonality().closeness, 60);
});

test("revoking and restoring the same consent in flight still invalidates the model result", async (t) => {
  const { store } = await fixture(t);
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: readerAccess,
    now: () => start,
    analyze: async () => {
      store.setCompanionSettings({ analysisEnabled: false });
      store.setCompanionSettings({ analysisEnabled: true });
      return decision();
    },
  });
  assert.equal(
    (await worker.processTurn(ingestExchange(store))).reason,
    "settings_changed",
  );
  assert.equal(store.listCompanionResponses().length, 0);
});

test("a direct interaction can lower closeness with bounded negative changes and no inactivity penalty", async (t) => {
  const { store } = await fixture(t);
  const accessProvider = () => ({
    ...readerAccess(),
    sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
  });
  let clock = start,
    delta = 5;
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider,
    now: () => clock,
    analyze: async () =>
      decision({
        action: "none",
        response: "",
        nextEligibleAt: null,
        relationshipChange: Object.fromEntries(
          dimensions.map((key) => [key, delta]),
        ),
      }),
  });
  for (let index = 0; index < 3; index++) {
    await worker.processTurn(
      ingestExchange(store, {
        sessionId: "micho",
        id: `positive-${index}`,
        time: clock,
      }),
    );
    clock += 3600001;
  }
  assert.equal(store.getMichoPersonality().closeness, 63);
  clock += 7 * 86400000;
  assert.equal(store.getMichoPersonality().closeness, 63);
  delta = -5;
  await worker.processTurn(
    ingestExchange(store, {
      sessionId: "micho",
      id: "correction",
      time: clock,
    }),
  );
  assert.equal(store.getMichoPersonality().closeness, 61);
});
