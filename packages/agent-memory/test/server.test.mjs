import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import {
  memoryFixture,
  sampleSource,
  sampleBatch,
  readerAccess,
} from "./helpers.mjs";

const prefix = "/api/agent-memory/v1";

async function fixture(t, options = {}) {
  const { createMemoryAuth } = await import("../src/auth.mjs");
  const { startMemoryServer } = await import("../src/server.mjs");
  const state = await memoryFixture(t);
  let clock = Date.parse("2026-12-08T12:00:00Z");
  const auth = createMemoryAuth({
    credentialDir: join(state.directory, "credentials"),
    now: () => clock,
  });
  const logs = [];
  const api = await startMemoryServer({
    store: state.store,
    auth,
    host: "127.0.0.1",
    port: 0,
    allowedOrigins: ["http://localhost:8000"],
    now: () => clock,
    log: (entry) => logs.push(entry),
    ...options,
  });
  state.cleanup(() => api.close());
  async function call(
    path,
    {
      token,
      body,
      method = body === undefined ? "GET" : "POST",
      headers = {},
    } = {},
  ) {
    const response = await fetch(`${api.url}${prefix}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      data: response.status === 204 ? null : await response.json(),
    };
  }
  const code = (await readFile(auth.pairCodePath, "utf8")).trim();
  const paired = await call("/pair", { body: { code } });
  assert.equal(paired.status, 200);
  const admin = paired.data.token;
  return {
    ...state,
    auth,
    api,
    call,
    admin,
    code,
    logs,
    advance: (ms) => {
      clock += ms;
    },
  };
}

async function tokenFor(f, role = "reader") {
  const result = await f.call("/tokens", {
    token: f.admin,
    body: {
      role,
      sourceId: role === "source" ? "source-a" : null,
      sessionGrants: readerAccess().sessionGrants,
      allowedProjects: ["project-a"],
      allowPersonal: true,
    },
  });
  assert.equal(result.status, 200);
  return result.data;
}

test("inline notes require current consent and source authority, and feedback hides a published note", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const batch = sampleBatch({ messageId: "question" });
  batch.messages.push({
    ...batch.messages[0],
    messageId: "answer",
    role: "assistant",
  });
  f.store.ingest("source-a", batch);
  f.store.setCompanionSettings({
    analysisEnabled: true,
    modelAnalysisEnabled: true,
    proactiveContactEnabled: true,
    inlineCompanionEnabled: true,
  });
  f.store.saveCompanionEvent({
    id: "note",
    userRef: batch.messages[0],
    answerRef: batch.messages[1],
    sourceAgentMessageId: "answer",
    backendId: "local",
    status: "generated",
    reason: "companion_opportunity",
    response: "Leave room to rest.",
    createdAt: "2026-12-08T12:00:00Z",
  });
  const input = { sourceId: "source-a", sessionId: "session-a" };
  const read = () =>
    f.call("/companion/responses/search", { token: f.admin, body: input });
  assert.equal((await read()).data[0].response, "Leave room to rest.");
  const reader = await tokenFor(f);
  assert.equal(
    (
      await f.call("/companion/responses/search", {
        token: reader.token,
        body: input,
      })
    ).status,
    403,
  );
  for (const consent of ["analysisEnabled", "inlineCompanionEnabled"]) {
    f.store.setCompanionSettings({ [consent]: false });
    assert.deepEqual((await read()).data, []);
    f.store.setCompanionSettings({ [consent]: true });
  }
  f.store.setCompanionSettings({
    proactiveContactEnabled: false,
    modelAnalysisEnabled: false,
  });
  assert.equal((await read()).data.length, 1);
  f.store.setSource({ ...sampleSource(), enabled: false });
  assert.deepEqual((await read()).data, []);
  f.store.setSource(sampleSource());
  const feedback = await f.call("/companion/responses/feedback", {
    token: f.admin,
    body: { id: "note", feedback: "not_now" },
  });
  assert.equal(feedback.status, 200);
  assert.equal(feedback.data.feedback, "not_now");
  assert.deepEqual((await read()).data, []);
});

test("pairing is one-use and expiration requires a fresh out-of-band code", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.call("/pair", { body: { code: f.code } })).status, 401);
  f.auth.rotatePairingCode();
  const expired = (await readFile(f.auth.pairCodePath, "utf8")).trim();
  f.advance(300001);
  assert.equal(
    (await f.call("/pair", { body: { code: expired } })).status,
    401,
  );
});

test("personality reads are admin-only and generic state overwrites remain unavailable", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  f.store.setMichoSession({
    conversationId: "micho",
    profileId: "profile",
    backendId: "local",
    updatedAt: "2026-12-08T12:00:00Z",
  });
  const { createMemoryAdminClient, createMemoryClient } =
    await import("../src/client.mjs");
  const admin = createMemoryAdminClient({ baseUrl: f.api.url, token: f.admin });
  assert.equal((await admin.getMichoPersonality()).state.closeness, 60);
  const reader = await tokenFor(f);
  assert.equal(
    (await f.call("/companion/personality", { token: reader.token })).status,
    403,
  );
  assert.equal(
    (
      await f.call("/companion/personality", {
        token: f.admin,
        method: "PUT",
        body: { closeness: 100 },
      })
    ).status,
    404,
  );
  assert.equal(
    typeof createMemoryClient({ baseUrl: f.api.url, token: reader.token })
      .getMichoPersonality,
    "undefined",
  );
  f.store.setCompanionSettings({
    analysisEnabled: true,
    proactiveContactEnabled: true,
  });
  const batch = sampleBatch({
    sessionId: "micho",
    text: "请把冷却改成一分钟。",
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
    text: "好的。",
    turnComplete: true,
  });
  f.store.ingest("source-a", batch);
  const { createMichoPersonalityWorker } =
    await import("../src/emotional/personality-worker.mjs");
  const worker = createMichoPersonalityWorker({
    store: f.store,
    accessProvider: () => ({
      ...readerAccess(),
      sessionGrants: [{ sourceId: "source-a", sessions: { mode: "all" } }],
    }),
    now: () => Date.parse("2026-12-08T12:00:00Z"),
    analyze: async () => {
      throw new Error("synthetic grading failure");
    },
  });
  await assert.rejects(
    worker.processTurn(f.store.findMessages({ messageId: "answer" })[0]),
  );
  const view = await admin.getMichoPersonality();
  assert.equal(view.state.nextEligibleAt, "2026-12-08T12:01:00.000Z");
  assert.equal(
    view.timeline.find((event) => event.kind === "cooldown").cooldownRequest
      .applied,
    true,
  );
  assert.equal(view.state.closeness, 60);
});

test("anchor descriptions round-trip through the admin client and invalid score marks leave settings intact", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const { createMemoryAdminClient } = await import("../src/client.mjs");
  const client = createMemoryAdminClient({
    baseUrl: f.api.url,
    token: f.admin,
  });
  const original = await client.getCompanionSettings();
  const anchors = original.closenessAnchors.map((anchor) => ({
    ...anchor,
    description: `User-defined relationship reference at ${anchor.score}.`,
  }));
  await client.setCompanionSettings({ ...original, closenessAnchors: anchors });
  assert.deepEqual(
    (await client.getCompanionSettings()).closenessAnchors,
    anchors,
  );
  const reader = await tokenFor(f);
  assert.equal(
    (
      await f.call("/companion/settings", {
        token: reader.token,
        method: "PUT",
        body: { closenessAnchors: anchors },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.call("/companion/settings", {
        token: f.admin,
        method: "PUT",
        body: {
          closenessAnchors: anchors.map((anchor) => ({ ...anchor, score: 50 })),
        },
      })
    ).status,
    422,
  );
  assert.deepEqual(
    (await client.getCompanionSettings()).closenessAnchors,
    anchors,
  );
});

test("only admins can explicitly set bound closeness through the client without changing settings", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const binding = {
    conversationId: "micho",
    profileId: "profile",
    backendId: "local",
    updatedAt: "2026-12-08T12:00:00Z",
  };
  f.store.setMichoSession(binding);
  const { createMemoryAdminClient } = await import("../src/client.mjs");
  const client = createMemoryAdminClient({
    baseUrl: f.api.url,
    token: f.admin,
  });
  const input = {
    binding,
    score: 72.5,
    expectedRevision: (await client.getMichoPersonality()).state.revision,
  };
  const reader = await tokenFor(f);
  assert.equal(
    (
      await f.call("/companion/personality/closeness", {
        method: "PUT",
        token: reader.token,
        body: input,
      })
    ).status,
    403,
  );
  const before = await client.getCompanionSettings();
  assert.equal((await client.setMichoCloseness(input)).closeness, 72.5);
  assert.equal((await client.getMichoPersonality()).state.closeness, 72.5);
  assert.deepEqual(await client.getCompanionSettings(), before);
  const revision = (await client.getMichoPersonality()).state.revision;
  for (const score of [-1, 101, "60", null]) {
    assert.equal(
      (
        await f.call("/companion/personality/closeness", {
          method: "PUT",
          token: f.admin,
          body: { ...input, score, expectedRevision: revision },
        })
      ).status,
      422,
    );
  }
  assert.equal(
    (
      await f.call("/companion/personality/closeness", {
        method: "PUT",
        token: f.admin,
        body: input,
      })
    ).status,
    409,
  );
  for (const score of [0, 100]) {
    const expectedRevision = (await client.getMichoPersonality()).state
      .revision;
    assert.equal(
      (await client.setMichoCloseness({ binding, score, expectedRevision }))
        .closeness,
      score,
    );
  }
});

test("branch migration is an admin-only compare-and-swap through the Memory client", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const from = {
    conversationId: "micho",
    profileId: "profile",
    backendId: "local",
    updatedAt: "2026-12-08T12:00:00Z",
  };
  const to = { ...from, conversationId: "micho-branch" };
  f.store.setMichoSession(from);
  const { createMemoryAdminClient } = await import("../src/client.mjs");
  const client = createMemoryAdminClient({
    baseUrl: f.api.url,
    token: f.admin,
  });
  await client.setMichoCloseness({
    binding: from,
    score: 80,
    expectedRevision: (await client.getMichoPersonality()).state.revision,
  });
  const reader = await tokenFor(f);
  assert.equal(
    (
      await f.call("/companion/session/migrate", {
        token: reader.token,
        body: { from, to },
      })
    ).status,
    403,
  );
  await client.migrateMichoSession({ from, to });
  assert.equal((await client.getMichoPersonality()).state.closeness, 80);
  assert.equal(
    (await client.getMichoSession()).conversationId,
    to.conversationId,
  );
  assert.equal(
    (
      await f.call("/companion/session/migrate", {
        token: f.admin,
        body: { from, to: { ...to, conversationId: "stale-target" } },
      })
    ).status,
    409,
  );
});

test("revocation denies an existing reader without exposing its token", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  f.store.ingest("source-a", sampleBatch());
  const reader = await tokenFor(f);
  assert.equal(
    (
      await f.call("/conversations/search", {
        token: reader.token,
        body: { query: "记忆", sort: "recent" },
      })
    ).data.hits.length,
    1,
  );
  assert.equal(
    (
      await f.call(`/tokens/${reader.tokenId}`, {
        token: f.admin,
        method: "DELETE",
      })
    ).status,
    204,
  );
  const denied = await f.call("/conversations/search", {
    token: reader.token,
    body: { query: "记忆", sort: "recent" },
  });
  assert.equal(denied.status, 401);
  assert.equal(
    JSON.stringify([...f.logs, denied.data]).includes(reader.token),
    false,
  );
  assert.equal(
    (await readFile(f.auth.statePath, "utf8")).includes(reader.token),
    false,
  );
});

test("source token cannot forge another source or administer configuration", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  f.store.setSource(sampleSource("source-b"));
  const source = await tokenFor(f, "source");
  assert.equal(
    (
      await f.call("/ingest", {
        token: source.token,
        body: sampleBatch({ sourceId: "source-b" }),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.call("/sources", {
        token: source.token,
        body: sampleSource("source-c"),
      })
    ).status,
    403,
  );
  assert.equal(f.store.getSource("source-c"), null);
});

test("foreign Host and Origin are rejected even on health and pairing routes", async (t) => {
  const f = await fixture(t);
  const deniedHost = await new Promise((resolve, reject) => {
    const req = httpRequest(
      `${f.api.url}${prefix}/healthz`,
      { headers: { host: "evil.example" } },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(deniedHost, 403);
  assert.equal(
    (await f.call("/healthz", { headers: { origin: "https://evil.example" } }))
      .status,
    403,
  );
  assert.equal(
    (await f.call("/healthz", { headers: { origin: "http://localhost:8000" } }))
      .status,
    200,
  );
});

test("body limit applies without Content-Length and returns a bounded error", async (t) => {
  const f = await fixture(t);
  const status = await new Promise((resolve, reject) => {
    const req = httpRequest(
      `${f.api.url}${prefix}/conversations/search`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${f.admin}`,
          "content-type": "application/json",
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
    req.write('{"query":"');
    for (let i = 0; i < 17; i++) req.write("x".repeat(65536));
    req.end('","sort":"recent"}');
  });
  assert.equal(status, 413);
});

test("reader cannot perform admin mutations and rate limit stops request sixty-one", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const reader = await tokenFor(f);
  assert.equal(
    (
      await f.call("/sources", {
        token: reader.token,
        body: sampleSource("other"),
      })
    ).status,
    403,
  );
  for (let i = 0; i < 59; i++)
    assert.equal(
      (
        await f.call("/conversations/search", {
          token: reader.token,
          body: { query: "", sort: "recent" },
        })
      ).status,
      200,
    );
  assert.equal(
    (
      await f.call("/conversations/search", {
        token: reader.token,
        body: { query: "", sort: "recent" },
      })
    ).status,
    429,
  );
});

test("companion settings are admin-only and observation/intents listings contain no message text", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const source = await tokenFor(f, "source");
  const input = sampleBatch({ text: "私密情绪正文" });
  input.messages[0].role = "user";
  input.messages[0].ingestionMode = "live";
  input.messages[0].completion = "complete";
  f.store.ingest("source-a", input);
  const observation = f.store.saveEmotionObservation({
    id: "observation-1",
    ref: input.messages[0],
    signal: "distress",
    intensity: "medium",
    confidence: "medium",
    target: "self",
    suggestedAction: "check_in",
    analyzerVersion: "test-v1",
    status: "active",
    expiresAt: "2026-12-12T00:00:00Z",
    createdAt: "2026-12-11T00:00:00Z",
  });
  f.store.createCareIntent({
    id: "intent-1",
    observationId: observation.id,
    ref: observation.ref,
    reason: "test",
    status: "queued",
    createdAt: "2026-12-11T00:00:00Z",
  });
  assert.deepEqual(
    (await f.call("/companion/settings", { token: f.admin })).data
      .analysisEnabled,
    false,
  );
  assert.equal(
    (
      await f.call("/companion/settings", {
        token: f.admin,
        method: "PUT",
        body: {
          analysisEnabled: true,
          proactiveContactEnabled: true,
          cooldownMs: 3600000,
          dailyLimit: 3,
          observationTtlMs: 86400000,
          quietHours: null,
          michoSourceIds: [],
        },
      })
    ).status,
    200,
  );
  const observations = await f.call("/companion/observations", {
    token: f.admin,
  });
  assert.equal(observations.status, 200);
  assert.equal(
    JSON.stringify(observations.data).includes("私密情绪正文"),
    false,
  );
  assert.equal(
    (await f.call("/companion/intents", { token: f.admin })).data[0].status,
    "queued",
  );
  const reader = await tokenFor(f);
  assert.equal(
    (await f.call("/companion/settings", { token: reader.token })).status,
    403,
  );
  assert.equal(
    (await f.call("/companion/observations", { token: reader.token })).status,
    403,
  );
  void source;
});

test("the admin client saves keyword and contact rules and rejects malformed settings without changing saved state", async (t) => {
  const f = await fixture(t);
  const { createMemoryAdminClient } = await import("../src/client.mjs");
  const client = createMemoryAdminClient({
    baseUrl: f.api.url,
    token: f.admin,
  });
  const current = await client.getCompanionSettings();
  const saved = await client.setCompanionSettings({
    ...current,
    cooldownMs: 900000,
    dailyLimit: 2,
    quietHours: { start: "22:00", end: "08:00" },
    keywordRules: {
      distress: ["  overloaded  ", "overloaded"],
      positive: [],
      highIntensity: [],
    },
  });
  assert.deepEqual(saved.keywordRules.distress, ["overloaded"]);
  assert.equal(saved.analysisEnabled, false);
  assert.deepEqual((await client.getCompanionSettings()).quietHours, {
    start: "22:00",
    end: "08:00",
  });
  const { keywordRules, ...legacySettings } = saved;
  const legacySave = await f.call("/companion/settings", {
    token: f.admin,
    method: "PUT",
    body: legacySettings,
  });
  assert.equal(legacySave.status, 200);
  assert.deepEqual(legacySave.data.keywordRules, keywordRules);
  for (const patch of [
    { keywordRules: { distress: [""], positive: [], highIntensity: [] } },
    {
      keywordRules: {
        distress: ["a".repeat(65)],
        positive: [],
        highIntensity: [],
      },
    },
    {
      keywordRules: {
        distress: Array(101).fill("overloaded"),
        positive: [],
        highIntensity: [],
      },
    },
    { quietHours: { start: "25:00", end: "08:00" } },
    { dailyLimit: -1 },
  ]) {
    assert.equal(
      (
        await f.call("/companion/settings", {
          token: f.admin,
          method: "PUT",
          body: { ...saved, ...patch },
        })
      ).status,
      422,
    );
    assert.throws(() => client.setCompanionSettings({ ...saved, ...patch }), {
      code: "VALIDATION",
    });
  }
  assert.deepEqual(await client.getCompanionSettings(), saved);
});

test("care feedback is admin-only and returns a conflict for stale expected status", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const input = sampleBatch({ text: "待反馈的情绪正文" });
  input.messages[0].role = "user";
  input.messages[0].ingestionMode = "live";
  input.messages[0].completion = "complete";
  f.store.ingest("source-a", input);
  const observation = f.store.saveEmotionObservation({
    id: "observation-feedback",
    ref: input.messages[0],
    signal: "distress",
    intensity: "medium",
    confidence: "medium",
    target: "self",
    suggestedAction: "check_in",
    analyzerVersion: "test-v1",
    status: "active",
    expiresAt: "2026-12-12T00:00:00Z",
    createdAt: "2026-12-11T00:00:00Z",
  });
  const intent = f.store.createCareIntent({
    id: "intent-feedback",
    observationId: observation.id,
    ref: observation.ref,
    reason: "test",
    status: "queued",
    createdAt: "2026-12-11T00:00:00Z",
  });
  const reader = await tokenFor(f);
  assert.equal(
    (
      await f.call(`/companion/intents/${intent.id}/feedback`, {
        token: reader.token,
        body: { feedback: "not_now" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.call(`/companion/intents/${intent.id}/feedback`, {
        token: f.admin,
        body: { feedback: "not_now", expectedStatus: "dispatched" },
      })
    ).status,
    409,
  );
  const changed = await f.call(`/companion/intents/${intent.id}/feedback`, {
    token: f.admin,
    body: { feedback: "not_now", expectedStatus: "queued" },
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.status, "cancelled");
});

test("Micho session binding is admin-only, preserves direct chat and requires explicit compare-and-clear before replacement", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  assert.equal(
    (await f.call("/companion/session", { token: f.admin })).data,
    null,
  );
  const binding = {
    conversationId: "conversation-a",
    profileId: "profile-a",
    backendId: "default-local",
    updatedAt: "2026-12-11T12:00:00Z",
  };
  assert.equal(
    (
      await f.call("/companion/session", {
        token: f.admin,
        method: "PUT",
        body: binding,
      })
    ).status,
    200,
  );
  assert.deepEqual(
    (await f.call("/companion/session", { token: f.admin })).data,
    { ...binding, updatedAt: "2026-12-11T12:00:00.000Z" },
  );
  assert.equal(
    (
      await f.call("/companion/session", {
        token: f.admin,
        method: "PUT",
        body: { ...binding, conversationId: "another-chat" },
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await f.call("/companion/session", {
        token: f.admin,
        method: "DELETE",
        body: { conversationId: "wrong", backendId: binding.backendId },
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await f.call("/companion/session", {
        token: f.admin,
        method: "DELETE",
        body: {
          conversationId: binding.conversationId,
          backendId: binding.backendId,
        },
      })
    ).status,
    204,
  );
  assert.equal(
    (await f.call("/companion/session", { token: f.admin })).data,
    null,
  );
  const reader = await tokenFor(f);
  assert.equal(
    (await f.call("/companion/session", { token: reader.token })).status,
    403,
  );
});

test("capture gaps survive successful traffic and invalid backfill cannot clear them", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const source = await tokenFor(f, "source");
  const input = sampleBatch();
  input.captureReports = [
    {
      id: "gap-1",
      sourceId: "source-a",
      sessionId: "session-a",
      segmentId: "live",
      captureEpochId: "epoch-live",
      status: "gap",
      reason: "buffer_overflow",
      occurredAt: "2026-12-08T12:00:00Z",
      lostRefs: [
        {
          sourceId: "source-a",
          sessionId: "session-a",
          segmentId: "live",
          messageId: "missing-message",
          revision: "r1",
        },
      ],
      coverageRefs: [],
      coveredReportIds: [],
    },
  ];
  assert.equal(
    (await f.call("/ingest", { token: source.token, body: input })).status,
    200,
  );
  assert.equal(
    (
      await f.call("/ingest", {
        token: source.token,
        body: sampleBatch({ messageId: "another" }),
      })
    ).status,
    200,
  );
  let views = await f.call("/sources", { token: f.admin });
  assert.equal(views.data[0].status.state, "capture_gap");
  const wrong = sampleBatch();
  wrong.messages = [];
  wrong.captureReports = [
    {
      ...input.captureReports[0],
      id: "complete-1",
      status: "complete",
      reason: "verified_backfill",
      lostRefs: [],
      coverageRefs: [input.captureReports[0].lostRefs[0]],
      coveredReportIds: ["gap-1"],
    },
  ];
  assert.equal(
    (await f.call("/ingest", { token: source.token, body: wrong })).status,
    409,
  );
  views = await f.call("/sources", { token: f.admin });
  assert.deepEqual(views.data[0].status.outstandingReportIds, ["gap-1"]);
});

test("expired capture lease reports unknown completeness rather than fabricated loss", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const source = await tokenFor(f, "source");
  assert.equal(
    (
      await f.call("/capture/leases", {
        token: source.token,
        body: {
          sourceId: "source-a",
          sessionId: "session-a",
          captureEpochId: "connection-epoch",
        },
      })
    ).status,
    200,
  );
  assert.equal(
    (await f.call("/sources", { token: f.admin })).data[0].status.state,
    "ready",
  );
  f.advance(15001);
  const status = (await f.call("/sources", { token: f.admin })).data[0].status;
  assert.equal(status.state, "completeness_unknown");
  assert.deepEqual(status.outstandingReportIds, []);
});

test("source HTTP views expose collector failures and recovery without clearing capture uncertainty", async (t) => {
  let statuses = [];
  const f = await fixture(t, { collectorStatuses: () => statuses });
  f.store.setSource({ ...sampleSource(), kind: "agent_server" });
  f.store.ingest("source-a", sampleBatch());
  const previousSync = "2026-12-08T11:55:00Z";
  const runtime = {
    sourceId: "source-a",
    state: "unsupported",
    lastSyncAt: previousSync,
    lastErrorCode: "UNSUPPORTED_SOURCE",
  };
  statuses = [runtime];

  let response = await f.call("/sources", { token: f.admin });
  assert.equal(response.status, 200);
  assert.equal(response.data[0].status.state, "unsupported");
  assert.equal(response.data[0].status.lastErrorCode, "UNSUPPORTED_SOURCE");
  assert.equal(response.data[0].status.lastSyncAt, previousSync);

  statuses = [{ ...runtime, state: "ready", lastErrorCode: null }];
  response = await f.call("/sources", { token: f.admin });
  assert.equal(response.data[0].status.state, "completeness_unknown");
  assert.equal(response.data[0].status.lastErrorCode, null);

  f.store.setSource({ ...f.store.getSource("source-a"), enabled: false });
  statuses = [runtime];
  response = await f.call("/sources", { token: f.admin });
  assert.equal(response.data[0].status.state, "paused");
  assert.equal(response.data[0].status.lastErrorCode, null);
});

test("stored credentials are protected by actual owner-only filesystem permissions", async (t) => {
  const f = await fixture(t);
  if (process.platform === "win32") {
    const identity = spawnSync(
      join(process.env.SystemRoot, "System32", "whoami.exe"),
      ["/user", "/fo", "csv", "/nh"],
      { encoding: "utf8" },
    ).stdout.match(/S-\d-\d+(?:-\d+)+/)[0];
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-Acl -LiteralPath $env:MEMORY_TEST_CREDENTIAL).Access | ForEach-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value }",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, MEMORY_TEST_CREDENTIAL: f.auth.statePath },
      },
    );
    assert.equal(result.status, 0);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/), [identity]);
  } else {
    assert.equal((await stat(f.auth.statePath)).mode & 0o777, 0o600);
  }
});

test("source registration rejects credential-like fields outside its public schema", async (t) => {
  const f = await fixture(t);
  const config = sampleSource();
  config.agentIdentity.apiKey = "not-for-source-metadata";
  assert.equal(
    (await f.call("/sources", { token: f.admin, body: config })).status,
    422,
  );
  assert.equal(f.store.getSource("source-a"), null);
});

test("invalid UTF-8 is rejected instead of silently changing captured text", async (t) => {
  const f = await fixture(t);
  const status = await new Promise((resolve, reject) => {
    const req = httpRequest(
      `${f.api.url}${prefix}/conversations/search`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${f.admin}`,
          "content-type": "application/json",
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      },
    );
    req.on("error", reject);
    req.end(
      Buffer.concat([
        Buffer.from('{"query":"'),
        Buffer.from([0xff]),
        Buffer.from('","sort":"recent"}'),
      ]),
    );
  });
  assert.equal(status, 400);
});

test("renewing an expired lease preserves the earlier unknown-completeness interval", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const source = await tokenFor(f, "source");
  const lease = {
    sourceId: "source-a",
    sessionId: "session-a",
    captureEpochId: "epoch",
  };
  assert.equal(
    (await f.call("/capture/leases", { token: source.token, body: lease }))
      .status,
    200,
  );
  f.advance(16000);
  assert.equal(
    (await f.call("/capture/leases", { token: source.token, body: lease }))
      .status,
    200,
  );
  const status = (await f.call("/sources", { token: f.admin })).data[0].status;
  assert.equal(status.state, "completeness_unknown");
  assert.equal(status.outstandingReportIds.length, 1);
});

test("verified backfill covers only a gap whose exact missing references now exist", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const source = await tokenFor(f, "source");
  const lostRef = {
    sourceId: "source-a",
    sessionId: "session-a",
    segmentId: "live",
    messageId: "lost",
    revision: "r1",
  };
  const gap = sampleBatch();
  gap.captureReports = [
    {
      id: "gap",
      sourceId: "source-a",
      sessionId: "session-a",
      segmentId: "live",
      captureEpochId: "epoch-live",
      status: "gap",
      reason: "buffer_overflow",
      occurredAt: "2026-12-08T12:00:00Z",
      lostRefs: [lostRef],
      coverageRefs: [],
      coveredReportIds: [],
    },
  ];
  assert.equal(
    (await f.call("/ingest", { token: source.token, body: gap })).status,
    200,
  );
  const filled = sampleBatch({ messageId: "lost", text: "补采的人工内容" });
  filled.captureReports = [
    {
      ...gap.captureReports[0],
      id: "covered",
      status: "complete",
      reason: "verified_backfill",
      lostRefs: [],
      coverageRefs: [lostRef],
      coveredReportIds: ["gap"],
    },
  ];
  assert.equal(
    (await f.call("/ingest", { token: source.token, body: filled })).status,
    200,
  );
  const status = (await f.call("/sources", { token: f.admin })).data[0].status;
  assert.deepEqual(status.outstandingReportIds, []);
  assert.notEqual(status.state, "capture_gap");
});

test("malformed batch fields fail validation without storing metadata or text", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const source = await tokenFor(f, "source");
  const cases = [
    (batch) => {
      batch.messages[0].identityKind = "invalid";
    },
    (batch) => {
      batch.conversations[0].apiKey = "secret-body-value";
    },
    (batch) => {
      batch.segments[0].startedAt = "yesterday";
    },
    (batch) => {
      batch.messages[0].parentMessageId = {};
    },
    (batch) => {
      batch.messages = [null];
    },
  ];
  const statuses = [];
  for (const mutate of cases) {
    const batch = sampleBatch();
    mutate(batch);
    statuses.push(
      (await f.call("/ingest", { token: source.token, body: batch })).status,
    );
  }
  assert.deepEqual(statuses, [422, 422, 422, 422, 422]);
  assert.equal(f.store.getConversation("source-a", "session-a"), null);
  assert.equal(JSON.stringify(f.logs).includes("secret-body-value"), false);
});

test("source cannot remap an existing unauthorized project to expose its history", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  f.store.ingest("source-a", sampleBatch({ projectId: "project-b" }));
  const source = await tokenFor(f, "source");
  assert.equal(
    (
      await f.call("/ingest", {
        token: source.token,
        body: sampleBatch({ messageId: "new", projectId: "project-a" }),
      })
    ).status,
    403,
  );
  assert.equal(
    f.store.getConversation("source-a", "session-a").projectId,
    "project-b",
  );
});

test("unknown completeness cannot be cleared using an unrelated stored message", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const source = await tokenFor(f, "source");
  const batch = sampleBatch();
  const report = {
    id: "unknown",
    sourceId: "source-a",
    sessionId: "session-a",
    segmentId: null,
    captureEpochId: "epoch-live",
    status: "uncertain",
    reason: "relay_exit",
    occurredAt: "2026-12-08T12:00:00Z",
    lostRefs: [],
    coverageRefs: [],
    coveredReportIds: [],
  };
  batch.captureReports = [report];
  assert.equal(
    (await f.call("/ingest", { token: source.token, body: batch })).status,
    200,
  );
  batch.captureReports = [
    {
      ...report,
      id: "clear",
      status: "complete",
      reason: "verified_backfill",
      coverageRefs: [
        {
          sourceId: "source-a",
          sessionId: "session-a",
          segmentId: "live",
          messageId: "m1",
          revision: "r1",
        },
      ],
      coveredReportIds: ["unknown"],
    },
  ];
  assert.equal(
    (await f.call("/ingest", { token: source.token, body: batch })).status,
    409,
  );
});

test("wrong revision evidence cannot cover a durable capture gap", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const source = await tokenFor(f, "source");
  const batch = sampleBatch();
  const missing = {
    sourceId: "source-a",
    sessionId: "session-a",
    segmentId: "live",
    messageId: "m1",
    revision: "r2",
  };
  const gap = {
    id: "revision-gap",
    sourceId: "source-a",
    sessionId: "session-a",
    segmentId: "live",
    captureEpochId: "epoch-live",
    status: "gap",
    reason: "buffer_overflow",
    occurredAt: "2026-12-08T12:00:00Z",
    lostRefs: [missing],
    coverageRefs: [],
    coveredReportIds: [],
  };
  batch.captureReports = [gap];
  assert.equal(
    (await f.call("/ingest", { token: source.token, body: batch })).status,
    200,
  );
  batch.captureReports = [
    {
      ...gap,
      id: "wrong-revision",
      status: "complete",
      reason: "verified_backfill",
      lostRefs: [],
      coverageRefs: [missing],
      coveredReportIds: [gap.id],
    },
  ];
  assert.equal(
    (await f.call("/ingest", { token: source.token, body: batch })).status,
    409,
  );
});

test("encoded source and session paths erase history without logging its text", async (t) => {
  const f = await fixture(t);
  const sourceId = "source/a%中文";
  const sessionId = "session/a%中文";
  f.store.setSource(sampleSource(sourceId));
  f.store.ingest(
    sourceId,
    sampleBatch({ sourceId, sessionId, text: "artificial-private-content" }),
  );
  assert.equal(
    (
      await f.call(
        `/conversations/${encodeURIComponent(sourceId)}/${encodeURIComponent(sessionId)}`,
        { token: f.admin, method: "DELETE" },
      )
    ).status,
    204,
  );
  assert.equal(f.store.getConversation(sourceId, sessionId), null);
  assert.equal(
    JSON.stringify(f.logs).includes("artificial-private-content"),
    false,
  );
});

test("pairing requests are limited to five per minute and recover after the window", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 4; i++)
    assert.equal(
      (await f.call("/pair", { body: { code: "wrong" } })).status,
      401,
    );
  assert.equal(
    (await f.call("/pair", { body: { code: "wrong" } })).status,
    429,
  );
  f.advance(60000);
  assert.equal(
    (await f.call("/pair", { body: { code: "wrong" } })).status,
    401,
  );
});

test("malformed authorization selectors return validation errors, not server failures", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const tokenInput = {
    role: "reader",
    sourceId: null,
    sessionGrants: [null],
    allowedProjects: [],
    allowPersonal: false,
  };
  assert.equal(
    (await f.call("/tokens", { token: f.admin, body: tokenInput })).status,
    422,
  );
  const config = sampleSource("invalid-selector");
  config.approvedSessions = { mode: "all", secret: "not-public-metadata" };
  assert.equal(
    (await f.call("/sources", { token: f.admin, body: config })).status,
    422,
  );
});

test("explicit root-to-scope mappings persist only within the source authorization", async (t) => {
  const f = await fixture(t);
  const config = {
    ...sampleSource(),
    approvedRoots: ["/approved"],
    scopeMappings: [
      { root: "/approved", scope: { kind: "project", projectId: "project-a" } },
    ],
  };
  assert.equal(
    (await f.call("/sources", { token: f.admin, body: config })).status,
    200,
  );
  assert.deepEqual(
    f.store.getSource("source-a").scopeMappings,
    config.scopeMappings,
  );
  config.scopeMappings[0].scope.projectId = "unapproved-project";
  assert.equal(
    (await f.call("/sources", { token: f.admin, body: config })).status,
    422,
  );
});

test("conversation-level public identity accepts no credential-like metadata", async (t) => {
  const f = await fixture(t);
  f.store.setSource(sampleSource());
  const source = await tokenFor(f, "source");
  const batch = sampleBatch();
  batch.conversations[0].agentIdentity = {
    id: "profile",
    name: "Unbranded profile",
    version: null,
    protocolVersion: null,
  };
  assert.equal(
    (await f.call("/ingest", { token: source.token, body: batch })).status,
    200,
  );
  batch.conversations[0].agentIdentity.apiKey = "not-public-identity-metadata";
  assert.equal(
    (await f.call("/ingest", { token: source.token, body: batch })).status,
    422,
  );
});
