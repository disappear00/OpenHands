import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  memoryFixture,
  sampleBatch,
  sampleSource,
  readerAccess,
} from "./helpers.mjs";
import { openMemoryStore } from "../src/store.mjs";
import { createMichoPersonalityWorker } from "../src/emotional/personality-worker.mjs";
import { searchConversations } from "../src/search.mjs";

const at = Date.parse("2026-12-08T12:00:00Z");
const identity = {
  backendId: "local",
  profileId: "profile",
  updatedAt: new Date(at).toISOString(),
};
const access = () => ({
  ...readerAccess(),
  sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
});

test("searching Micho by its canonical name retrieves all authorized role sessions after a rename, not a namesake", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setMichoIdentity(identity);
  for (const sessionId of ["first", "second", "namesake"]) {
    exchange(
      store,
      sessionId,
      sessionId === "namesake" ? "other-profile" : "profile",
    );
    const metadata = store.getConversation("source-a", sessionId);
    metadata.agentIdentity.name =
      sessionId === "namesake" ? "micho" : "renamed";
    store.ingest("source-a", {
      conversations: [metadata],
      segments: [],
      messages: [],
      captureReports: [],
      streamId: "rename",
      nextCursor: sessionId,
    });
  }

  const result = searchConversations(
    store,
    { query: "", sort: "recent", agentName: "micho" },
    access(),
  );

  assert.deepEqual(
    [...new Set(result.hits.map((hit) => hit.ref.sessionId))].sort(),
    ["first", "second"],
  );
  const restricted = searchConversations(
    store,
    { query: "", sort: "recent", agentName: "micho" },
    {
      ...access(),
      sessionGrants: [
        {
          sourceId: "source-a",
          sessions: { mode: "selected", sessionIds: ["first"] },
        },
      ],
    },
  );
  assert.deepEqual(
    [...new Set(restricted.hits.map((hit) => hit.ref.sessionId))],
    ["first"],
  );
});
function exchange(store, sessionId, profileId = "profile") {
  const batch = sampleBatch({
    sessionId,
    messageId: `${sessionId}-user`,
    text: "谢谢，你理解我了",
  });
  batch.conversations[0].agentIdentity = {
    id: profileId,
    name: profileId === "profile" ? "micho" : "default",
    version: null,
    protocolVersion: 1,
  };
  batch.messages[0] = {
    ...batch.messages[0],
    role: "user",
    ingestionMode: "live",
    completion: "complete",
  };
  batch.messages.push({
    ...batch.messages[0],
    messageId: `${sessionId}-answer`,
    role: "assistant",
    text: "我听到了。",
    parentMessageId: `${sessionId}-user`,
    turnComplete: true,
  });
  store.ingest("source-a", batch);
  return store.findMessages({ sessionId });
}

test("legacy relationship state migrates once to role ownership without losing manual baseline, timing or transcript", async (t) => {
  const f = await memoryFixture(t);
  f.store.setSource(sampleSource());
  f.store.setMichoSession({ ...identity, conversationId: "original" });
  f.store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  const before = f.store.setMichoCloseness({
    binding: f.store.getMichoSession(),
    score: 77,
    expectedRevision: f.store.getMichoPersonality().revision,
  });
  exchange(f.store, "original");
  const messages = f.store.findMessages();
  const current = f.store.getMichoPersonality();
  f.store.saveMichoDecision({
    id: "historical-relationship",
    eventKey: "historical-relationship",
    bindingKey: current.bindingKey,
    expectedRevision: current.revision,
    userRef: messages.find((message) => message.role === "user"),
    answerRef: messages.find((message) => message.role === "assistant"),
    kind: "relationship",
    status: "suppressed",
    reason: "Existing relationship evidence",
    response: null,
    createdAt: identity.updatedAt,
    nextEligibleAt: null,
    analysis: null,
  });
  const timeline = f.store.listMichoTimeline();
  const cached = f.store.getMichoPersonality();
  f.store.close();
  // A persisted pre-upgrade owner key, not a new-format fixture.
  const db = new DatabaseSync(join(f.directory, "memory.sqlite"));
  const oldKey = JSON.stringify(["local", "profile", "original"]);
  db.prepare("UPDATE companion_meta SET value=? WHERE key=?").run(
    JSON.stringify({
      ...cached,
      bindingKey: oldKey,
      nextEligibleAt: new Date(at + 60000).toISOString(),
    }),
    `micho-state:${oldKey}`,
  );
  db.close();
  const store = openMemoryStore({
    databasePath: join(f.directory, "memory.sqlite"),
  });
  f.cleanup(() => store.close());

  assert.deepEqual(store.getMichoIdentity(), identity);
  const migrated = store.getMichoPersonality();
  assert.equal(migrated.closeness, 77);
  assert.deepEqual(migrated.baselineDimensions, before.baselineDimensions);
  assert.equal(migrated.scoreEpoch, before.scoreEpoch);
  assert.equal(migrated.nextEligibleAt, new Date(at + 60000).toISOString());
  assert.deepEqual(store.findMessages(), messages);
  const withoutOwner = ({ bindingKey, ...event }) => event;
  assert.deepEqual(
    store.listMichoTimeline().map(withoutOwner),
    timeline.map(withoutOwner),
  );
  assert.ok(
    store
      .listMichoTimeline()
      .every((event) => event.bindingKey === migrated.bindingKey),
  );
  store.setMichoIdentity({
    ...identity,
    updatedAt: new Date(at + 1000).toISOString(),
  });
  assert.equal(store.getMichoPersonality().revision, migrated.revision);
  store.clearMichoSession("original", "local");
  assert.equal(store.getMichoPersonality().closeness, 77);
});

test("all Micho sessions update one relationship and none is treated as a general-Agent proactive trigger", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setMichoIdentity(identity);
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  const inputs = [];
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: access,
    now: () => at,
    analyze: async (input) => {
      inputs.push(input);
      return {
        action: "none",
        response: "",
        evidence: [input.user.text],
        confidence: "high",
        target: "self",
        contactPreference: "unchanged",
        bypassCooldown: false,
        newSituation: false,
        nextEligibleAt: null,
        relationshipChange: Object.fromEntries(
          [
            "familiarity",
            "communicationQuality",
            "trust",
            "personaFit",
            "proactiveReceptivity",
            "continuity",
          ].map((key) => [key, 0.1]),
        ),
      };
    },
  });
  for (const id of ["first", "second"]) {
    const rows = exchange(store, id);
    assert.equal(
      (await worker.processTurn(rows.find((row) => row.role === "user")))
        .reason,
      "waiting_for_answer",
    );
    await worker.processTurn(rows.find((row) => row.role === "assistant"));
  }
  assert.deepEqual(
    inputs.map((input) => input.task),
    ["relationship_update", "relationship_update"],
  );
  assert.equal(
    store.listMichoTimeline().filter((event) => event.kind === "relationship")
      .length,
    2,
  );
  assert.equal(store.getMichoPersonality().closeness, 60.2);
});

test("a proactive card remains unassociated with a created session until a user opens it", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setMichoIdentity(identity);
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  const worker = createMichoPersonalityWorker({
    store,
    accessProvider: access,
    now: () => at,
    analyze: async (input) => ({
      action: "care",
      response: "慢慢来，我在。",
      evidence: [input.user.text],
      confidence: "high",
      target: "self",
      contactPreference: "unchanged",
      bypassCooldown: false,
      newSituation: false,
      nextEligibleAt: null,
      cooldownMinutes: 1,
    }),
  });
  const rows = exchange(store, "general", "default-profile");
  const result = await worker.processTurn(
    rows.find((row) => row.role === "user"),
  );
  assert.equal(result.status, "generated");
  assert.equal(result.timeline.directDelivery, undefined);
  assert.equal(result.timeline.chat.status, "unopened");
  assert.equal(store.claimMichoDirectMessage({ now: at }), null);
  assert.deepEqual(store.findMessages({ sessionId: "general" }), rows);
});
