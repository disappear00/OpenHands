import test from "node:test";
import assert from "node:assert/strict";
import {
  memoryFixture,
  sampleBatch,
  sampleSource,
  readerAccess,
} from "./helpers.mjs";
import {
  createInlineCompanionWorker,
  getMichoContext,
  searchCompanionEvents,
} from "../src/emotional/inline-companion.mjs";
import { buildTemporalContext } from "../src/emotional/temporal-context.mjs";
import { openMemoryStore } from "../src/store.mjs";
import { join } from "node:path";
import { createEmotionWorker } from "../src/emotional/companion.mjs";
import {
  createMichoModelAnalyzer,
  parseEmotionModelResult,
} from "../src/emotional/model-analyzer.mjs";
import { MICHO_EXECUTION_TAG } from "../src/client.mjs";

function exchange() {
  const batch = sampleBatch({
    messageId: "question",
    text: "明天面试，我一整晚睡不着",
  });
  batch.messages[0] = {
    ...batch.messages[0],
    role: "user",
    ingestionMode: "live",
    completion: "complete",
  };
  batch.messages.push({
    ...batch.messages[0],
    messageId: "answer",
    role: "assistant",
    text: "先整理面试材料。",
    parentMessageId: "question",
    turnComplete: true,
  });
  return batch;
}

const result = {
  signal: "distress",
  suggestedAction: "check_in",
  target: "self",
  intensity: "medium",
  confidence: "high",
  needs: ["listening"],
  evidence: ["一整晚睡不着"],
  mainAnswerAddressed: false,
  response: "今晚不必把所有事情都准备完，先留一点休息时间。",
};

test("a completed exchange creates one isolated supplement and retracts it when evidence changes", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setMichoSession({
    conversationId: "micho",
    profileId: "profile",
    backendId: "local",
    updatedAt: new Date().toISOString(),
  });
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
    inlineCompanionEnabled: true,
    modelAnalysisEnabled: true,
    cooldownMs: 0,
  });
  store.ingest("source-a", exchange());
  let calls = 0;
  const worker = createInlineCompanionWorker({
    store,
    accessProvider: readerAccess,
    analyze: async () => {
      calls++;
      return result;
    },
    now: () => Date.parse("2026-12-08T12:00:00Z"),
  });
  const response = await worker.processTurn(
    store.getMessage({
      sourceId: "source-a",
      sessionId: "session-a",
      segmentId: "live",
      messageId: "answer",
      revision: "r1",
    }),
  );
  assert.equal(response.status, "generated");
  assert.equal(response.response.sourceAgentMessageId, "answer");
  await worker.processTurn(store.getMessage(response.response.answerRef));
  assert.equal(calls, 1);
  assert.equal(
    store.listCompanionResponses({
      sourceId: "source-a",
      sessionId: "session-a",
    }).length,
    1,
  );
  assert.equal(store.listCareIntents().length, 0);
  assert.equal(store.findMessages({ sessionId: "micho" }).length, 0);
  const edited = exchange();
  edited.messages = [
    { ...edited.messages[1], revision: "r2", text: "我理解你的紧张，先休息。" },
  ];
  store.ingest("source-a", edited);
  assert.equal(
    store.listCompanionResponses({
      sourceId: "source-a",
      sessionId: "session-a",
    }).length,
    0,
  );
});

test("direct binding and companion projections survive reopening the authoritative store", async (t) => {
  const f = await memoryFixture(t);
  f.store.setSource(sampleSource());
  f.store.ingest("source-a", exchange());
  const binding = {
    conversationId: "micho",
    profileId: "profile",
    backendId: "local",
    updatedAt: new Date().toISOString(),
  };
  f.store.setMichoSession(binding);
  const [answer, user] = f.store.findMessages();
  f.store.saveCompanionEvent({
    id: "saved",
    userRef: user,
    answerRef: answer,
    sourceAgentMessageId: "answer",
    backendId: "local",
    status: "generated",
    reason: "test",
    response: "陪你一起整理。",
    createdAt: binding.updatedAt,
  });
  f.store.close();
  const reopened = openMemoryStore({
    databasePath: join(f.directory, "memory.sqlite"),
  });
  f.cleanup(() => reopened.close());
  assert.deepEqual(reopened.getMichoSession(), binding);
  assert.equal(reopened.listCompanionResponses()[0].response, "陪你一起整理。");
});

test("the existing message-change worker waits for completion without replaying imported messages", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setCompanionSettings({
    analysisEnabled: true,
    inlineCompanionEnabled: true,
  });
  const batch = exchange();
  batch.messages[1].turnComplete = false;
  store.ingest("source-a", batch);
  const processed = [];
  const worker = createEmotionWorker({
    store,
    processTurn: async (message) => {
      if (message.turnComplete) processed.push(message);
      return { status: "ignored" };
    },
  });
  await worker.processOne();
  await worker.processOne();
  const completed = exchange();
  completed.messages = [
    { ...completed.messages[1], ingestionMode: "backfill" },
  ];
  store.ingest("source-a", completed);
  await worker.processOne();
  assert.equal(processed.length, 1);
  assert.equal(processed[0].ingestionMode, "live");
  store.ingest("source-a", completed);
  assert.equal((await worker.processOne()).status, "idle");
});

test("revocation or settings changes while the model is running prevent publication", async (t) => {
  for (const change of [
    {
      name: "source revocation",
      apply: (store) => store.setSource({ ...sampleSource(), enabled: false }),
      reason: "unauthorized",
    },
    {
      name: "analysis consent",
      apply: (store) => store.setCompanionSettings({ analysisEnabled: false }),
      reason: "settings_changed",
    },
    {
      name: "contact consent",
      apply: (store) =>
        store.setCompanionSettings({ proactiveContactEnabled: false }),
      reason: "settings_changed",
    },
    {
      name: "date context",
      apply: (store) =>
        store.setCompanionSettings({ timeZone: "Asia/Shanghai" }),
      reason: "settings_changed",
    },
  ])
    await t.test(change.name, async (t) => {
      const { store } = await memoryFixture(t);
      store.setSource(sampleSource());
      store.setMichoSession({
        conversationId: "micho",
        profileId: "profile",
        backendId: "local",
        updatedAt: new Date().toISOString(),
      });
      store.setCompanionSettings({
        analysisEnabled: true,
        proactiveContactEnabled: true,
        inlineCompanionEnabled: true,
        modelAnalysisEnabled: true,
      });
      store.ingest("source-a", exchange());
      const worker = createInlineCompanionWorker({
        store,
        accessProvider: readerAccess,
        now: () => Date.parse("2026-12-08T12:00:00Z"),
        analyze: async () => {
          change.apply(store);
          return result;
        },
      });
      assert.equal(
        (
          await worker.processTurn(
            store.findMessages({ messageId: "answer" })[0],
          )
        ).reason,
        change.reason,
      );
      assert.equal(store.listCompanionResponses().length, 0);
    });
});

test("isolated model execution uses the selected LLM, disables task tools and deletes only its own execution", async (t) => {
  const { store } = await memoryFixture(t);
  store.setMichoSession({
    conversationId: "micho",
    profileId: "profile",
    backendId: "local",
    updatedAt: new Date().toISOString(),
  });
  const requests = [],
    deleted = [];
  const analyzer = createMichoModelAnalyzer({
    store,
    profiles: {
      listAgentProfiles: async () => ({
        profiles: [
          {
            id: "profile",
            name: "renamed",
            agent_kind: "openhands",
            llm_profile_ref: "selected",
          },
        ],
      }),
      materializeAgentProfile: async () => ({
        valid: true,
        resolved_settings: {
          llm: { api_key: "REDACTED" },
          tools: [{ name: "terminal" }],
          mcp_config: {
            "agent-memory": { command: "node" },
            unrelated: { command: "private-tool" },
          },
        },
      }),
    },
    llmProfiles: {
      getProfile: async (name, options) => {
        assert.equal(name, "selected");
        assert.equal(options.exposeSecrets, "plaintext");
        return { config: { model: "qa-model", api_key: "synthetic-key" } };
      },
    },
    client: {
      getConversation: async (id) =>
        id === "micho"
          ? { workspace: { working_dir: "/approved" } }
          : { execution_status: "finished" },
      createConversation: async (request) => {
        requests.push(request);
        return { id: "execution" };
      },
      getAgentFinalResponse: async () => ({
        response: JSON.stringify({
          ...result,
          cooldownMinutes: 1,
          evidence: [],
          evidenceCandidateIds: [
            JSON.parse(
              requests
                .at(-1)
                .initial_message.content[0].text.split("\n")
                .slice(1)
                .join("\n"),
            ).evidenceCandidates[0].id,
          ],
        }),
      }),
      deleteConversation: async (id) => {
        deleted.push(id);
      },
    },
  });
  const analysis = await analyzer.analyze({
    user: exchange().messages[0],
    answer: exchange().messages[1],
    context: { relationship: "explicit preferences only" },
  });
  assert.match(analysis.analyzerVersion, /^codeact-/);
  assert.equal(analysis.cooldownMinutes, 1);
  assert.deepEqual(requests[0].agent_settings.tools, []);
  assert.equal(
    typeof requests[0].agent_settings.agent_context.system_message_suffix,
    "string",
  );
  assert.equal(
    Object.hasOwn(requests[0].agent_settings, "system_message_suffix"),
    false,
  );
  assert.equal(requests[0].agent_settings.llm.api_key, "synthetic-key");
  // The grading task is already bounded. Summarizing its only exchange can
  // discard the original evidence or loop on uncompressible system/MCP tokens.
  assert.equal(requests[0].agent_settings.condenser.enabled, false);
  const inputData = JSON.parse(
    requests[0].initial_message.content[0].text.split("\n").slice(1).join("\n"),
  );
  assert.ok(inputData.evidenceCandidates.length);
  assert.ok(
    inputData.evidenceCandidates.every(
      ({ id, text: quote }) =>
        typeof id === "string" &&
        id.length > 0 &&
        typeof quote === "string" &&
        quote.length > 0 &&
        quote.length <= 200 &&
        exchange().messages[0].text.includes(quote),
    ),
  );
  assert.equal(analysis.evidence[0], inputData.evidenceCandidates[0].text);
  for (const ids of [[], ["missing-id"]])
    assert.throws(
      () =>
        parseEmotionModelResult(
          JSON.stringify({ ...result, evidenceCandidateIds: ids }),
          { evidenceCandidates: inputData.evidenceCandidates },
        ),
      { code: "VALIDATION" },
    );
  assert.deepEqual(Object.keys(requests[0].agent_settings.mcp_config), [
    "agent-memory",
  ]);
  assert.deepEqual(deleted, ["execution"]);
  // SDK ConversationConfig's public tag grammar, not a snapshot of our chosen tag.
  assert.match(Object.keys(requests[0].tags)[0], /^[a-z0-9]+$/);
  assert.equal(requests[0].tags[MICHO_EXECUTION_TAG], "emotion");
  assert.throws(
    () =>
      parseEmotionModelResult(
        JSON.stringify({ ...result, confidence: "certain" }),
      ),
    (error) =>
      error.code === "VALIDATION" &&
      error.validationErrors?.some(
        (item) => item.loc.includes("confidence") && item.type === "enum",
      ),
  );
  assert.throws(
    () =>
      parseEmotionModelResult(
        JSON.stringify({ ...result, cooldownMinutes: "1" }),
      ),
    { code: "VALIDATION" },
  );
  await assert.rejects(
    analyzer.analyze({ user: exchange().messages[0], task: "unknown-task" }),
    { code: "VALIDATION" },
  );
  assert.equal(requests.length, 1);
});

test("a terminal internal execution failure is diagnosed and cleans up only its execution", async (t) => {
  const { store } = await memoryFixture(t);
  store.setMichoSession({
    conversationId: "micho",
    profileId: "profile",
    backendId: "local",
    updatedAt: new Date().toISOString(),
  });
  const failures = [],
    deleted = [];
  const analyzer = createMichoModelAnalyzer({
    store,
    profiles: {
      listAgentProfiles: async () => ({
        profiles: [
          {
            id: "profile",
            name: "micho",
            agent_kind: "openhands",
            llm_profile_ref: "selected",
          },
        ],
      }),
      materializeAgentProfile: async () => ({
        valid: true,
        resolved_settings: {},
      }),
    },
    llmProfiles: {
      getProfile: async () => ({ config: { model: "synthetic-model" } }),
    },
    client: {
      getConversation: async (id) =>
        id === "micho"
          ? { workspace: { working_dir: "/approved" } }
          : { execution_status: "error" },
      createConversation: async () => ({ id: "internal" }),
      deleteConversation: async (id) => {
        deleted.push(id);
      },
    },
    onFailure: (failure) => {
      failures.push(failure);
    },
  });

  await assert.rejects(analyzer.analyze({ user: exchange().messages[0] }), {
    code: "UNAVAILABLE",
  });

  assert.equal(failures[0]?.stage, "execution_status");
  assert.deepEqual(deleted, ["internal"]);
});

test("policy blocks unapproved, replayed, low confidence and already-addressed exchanges before publishing", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.setMichoSession({
    conversationId: "micho",
    profileId: "profile",
    backendId: "local",
    updatedAt: new Date().toISOString(),
  });
  store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
    inlineCompanionEnabled: true,
    modelAnalysisEnabled: true,
  });
  store.ingest("source-a", exchange());
  const answer = store.findMessages({ messageId: "answer" })[0];
  const denied = createInlineCompanionWorker({
    store,
    accessProvider: () => ({ ...readerAccess(), sessionGrants: [] }),
    analyze: async () => {
      assert.fail("must not call model");
    },
  });
  assert.equal((await denied.processTurn(answer)).reason, "unauthorized");
  const worker = createInlineCompanionWorker({
    store,
    accessProvider: readerAccess,
    analyze: async () => ({ ...result, mainAnswerAddressed: true }),
    now: () => Date.parse("2026-12-08T12:00:00Z"),
  });
  assert.equal(
    (await worker.processTurn({ ...answer, ingestionMode: "backfill" })).reason,
    "not_live_turn",
  );
  assert.equal((await worker.processTurn(answer)).reason, "already_addressed");
  assert.equal(
    store.listCompanionResponses({
      sourceId: "source-a",
      sessionId: "session-a",
    }).length,
    0,
  );
});

test("Micho context reuses confirmed memory, honors reader scope and has a bounded serialized budget", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  store.ingest("source-a", exchange());
  store.createManualMemory(
    {
      scope: { kind: "project", projectId: "project-a" },
      category: "preference",
      text: "先倾听，再给建议",
    },
    { role: "admin" },
  );
  const context = getMichoContext(
    store,
    { sourceId: "source-a", sessionId: "session-a", query: "", limit: 5 },
    readerAccess(),
  );
  assert.equal(context.memories[0].text, "先倾听，再给建议");
  assert.ok(JSON.stringify(context).length <= 5500);
  assert.throws(
    () =>
      getMichoContext(
        store,
        { sourceId: "source-a", sessionId: "private" },
        readerAccess(),
      ),
    /authorized/,
  );
});

test("temporal context uses the user's local date, configured anniversaries and Chinese lunar new year without assuming cultural preference", () => {
  const now = Date.parse("2026-02-16T17:30:00Z");
  const context = buildTemporalContext(now, {
    timeZone: "Asia/Shanghai",
    importantDates: [{ id: "birthday", label: "生日", monthDay: "02-17" }],
  });
  assert.equal(context.localDate, "2026-02-17");
  assert.equal(context.localTime, "01:30");
  assert.deepEqual(
    context.importantDates.map((date) => date.id),
    ["birthday"],
  );
  assert.ok(context.calendarHints.includes("lunar_new_year"));
  assert.equal(
    buildTemporalContext(now, { timeZone: "UTC" }).localDate,
    "2026-02-16",
  );
});

test("Micho can retrieve an old related supplement beyond the recent window without loading all intervening history", async (t) => {
  const { store } = await memoryFixture(t);
  store.setSource(sampleSource());
  for (let index = 0; index < 105; index++) {
    const batch = exchange();
    batch.messages = batch.messages.map((message) => ({
      ...message,
      messageId: `${message.messageId}-${index}`,
    }));
    store.ingest("source-a", batch);
    store.saveCompanionEvent({
      id: `event-${index}`,
      userRef: batch.messages[0],
      answerRef: batch.messages[1],
      sourceAgentMessageId: batch.messages[1].messageId,
      backendId: "local",
      status: "generated",
      reason: "test",
      response: index === 0 ? "去年提过的作品集" : "Another unrelated note",
      createdAt: new Date(
        Date.parse("2025-12-01T00:00:00Z") + index * 86400000,
      ).toISOString(),
    });
  }
  const found = searchCompanionEvents(
    store,
    { sourceId: "source-a", sessionId: "session-a", query: "作品集", limit: 1 },
    readerAccess(),
  );
  assert.equal(found.items[0].content, "去年提过的作品集");
  assert.equal(found.items.length, 1);
  assert.equal(
    searchCompanionEvents(
      store,
      {
        sourceId: "source-a",
        sessionId: "session-a",
        from: "2025-12-01T02:00:00+02:00",
        to: "2025-12-02T00:00:00Z",
        limit: 1,
      },
      readerAccess(),
    ).items[0].id,
    "event-0",
  );
  assert.throws(
    () =>
      searchCompanionEvents(
        store,
        { sourceId: "source-a", sessionId: "session-a", from: "invalid" },
        readerAccess(),
      ),
    { code: "VALIDATION" },
  );
  assert.throws(
    () =>
      searchCompanionEvents(
        store,
        {
          sourceId: "source-a",
          sessionId: "session-a",
          from: "2025-12-02T00:00:00Z",
          to: "2025-12-01T00:00:00Z",
        },
        readerAccess(),
      ),
    { code: "VALIDATION" },
  );
});
