import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { MemoryError } from "../src/client.mjs";
import { memoryFixture, sampleSource, sampleBatch } from "./helpers.mjs";

const batchFor = (sourceId, valid = true) => {
  const batch = sampleBatch({ sourceId });
  batch.conversations[0].cwd = "/approved";
  batch.streamId = "agent-server-reconcile";
  batch.nextCursor = `cursor-${sourceId}`;
  if (!valid) batch.messages[0].role = "invalid";
  return batch;
};
async function fixture(t, ids = ["source-a"]) {
  const f = await memoryFixture(t);
  const sources = ids.map((id) => ({
    ...sampleSource(id),
    kind: "agent_server",
    approvedRoots: ["/approved"],
  }));
  sources.forEach((source) => f.store.setSource(source));
  return { ...f, sources };
}
async function waitFor(predicate) {
  const deadline = Date.now() + 2000;
  while (!predicate()) {
    if (Date.now() >= deadline)
      throw new Error("Scheduler condition timed out");
    await delay(5);
  }
}
async function flush() {
  for (let i = 0; i < 30; i++) await Promise.resolve();
}

test("browser-free collectors run at most two sources concurrently and never overlap the same source", async (t) => {
  const { startCollectors } = await import("../src/connectors/scheduler.mjs");
  const f = await fixture(t, ["source-a", "source-b", "source-c"]);
  let release, started;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const firstTwo = new Promise((resolve) => {
    started = resolve;
  });
  const active = new Set();
  const overlaps = [];
  let maximum = 0;
  const connector = async ({ source }) => {
    if (active.has(source.id)) overlaps.push(source.id);
    active.add(source.id);
    maximum = Math.max(maximum, active.size);
    if (active.size === 2) started();
    await gate;
    active.delete(source.id);
    return batchFor(source.id);
  };
  const collectors = startCollectors({
    sources: f.sources,
    store: f.store,
    connectors: { agent_server: connector },
    intervalMs: 5,
    signal: new AbortController().signal,
  });
  f.cleanup(() => collectors.stop());
  await firstTwo;
  assert.equal(maximum, 2);
  release();
  await waitFor(() =>
    f.sources.every(
      (source) =>
        f.store.getCursor(source.id, "agent-server-reconcile") !== null,
    ),
  );
  await collectors.stop();
  assert.deepEqual(overlaps, []);
  assert.equal(
    collectors.statuses().every((status) => status.lastSyncAt !== null),
    true,
  );
});

test("duplicate source references cannot schedule overlapping jobs for one durable source", async (t) => {
  const { startCollectors } = await import("../src/connectors/scheduler.mjs");
  const f = await fixture(t);
  let release, entered;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  let active = 0,
    maximum = 0;
  const collectors = startCollectors({
    sources: [f.sources[0], f.sources[0]],
    store: f.store,
    connectors: {
      agent_server: async () => {
        maximum = Math.max(maximum, ++active);
        entered();
        await gate;
        active--;
        return batchFor("source-a");
      },
    },
    intervalMs: 5,
    signal: new AbortController().signal,
  });
  f.cleanup(async () => {
    release();
    await collectors.stop();
  });
  await started;
  await flush();
  assert.equal(maximum, 1);
  release();
  await collectors.stop();
});

test("failed ingest does not advance a watermark and restart retries the stored cursor", async (t) => {
  const { startCollectors } = await import("../src/connectors/scheduler.mjs");
  const f = await fixture(t);
  const cursors = [];
  let valid = false;
  const connectors = {
    agent_server: async ({ source, cursor }) => {
      cursors.push(cursor);
      return batchFor(source.id, valid);
    },
  };
  const first = startCollectors({
    sources: f.sources,
    store: f.store,
    connectors,
    intervalMs: 5,
    signal: new AbortController().signal,
  });
  f.cleanup(() => first.stop());
  await waitFor(() => first.statuses()[0].lastErrorCode !== null);
  await first.stop();
  assert.equal(f.store.getCursor("source-a", "agent-server-reconcile"), null);
  assert.equal(f.store.getConversation("source-a", "session-a"), null);
  valid = true;
  const second = startCollectors({
    sources: f.sources,
    store: f.store,
    connectors,
    intervalMs: 5,
    signal: new AbortController().signal,
  });
  f.cleanup(() => second.stop());
  await waitFor(
    () => f.store.getCursor("source-a", "agent-server-reconcile") !== null,
  );
  await second.stop();
  assert.deepEqual(cursors.slice(0, 2), [null, null]);
  assert.ok(cursors.slice(2).every((cursor) => cursor === "cursor-source-a"));
});

test("successful batches with unfinished backfill remain syncing rather than claiming readiness", async (t) => {
  const { startCollectors } = await import("../src/connectors/scheduler.mjs");
  const f = await fixture(t);
  const collectors = startCollectors({
    sources: f.sources,
    store: f.store,
    connectors: {
      agent_server: async () => ({
        ...batchFor("source-a"),
        syncState: "syncing",
      }),
    },
    intervalMs: 5000,
    signal: new AbortController().signal,
  });
  f.cleanup(() => collectors.stop());
  await waitFor(() => collectors.statuses()[0].lastSyncAt !== null);
  await collectors.stop();
  assert.equal(collectors.statuses()[0].state, "syncing");
});

test("bounded cancellation discards late results without ingesting or starting more work", async (t) => {
  const { startCollectors } = await import("../src/connectors/scheduler.mjs");
  const f = await fixture(t);
  let release, entered;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const control = new AbortController();
  let attempts = 0;
  const collectors = startCollectors({
    sources: f.sources,
    store: f.store,
    connectors: {
      agent_server: async ({ source }) => {
        attempts++;
        entered();
        await gate;
        return batchFor(source.id);
      },
    },
    intervalMs: 5,
    signal: control.signal,
  });
  f.cleanup(() => collectors.stop());
  await started;
  control.abort();
  release();
  await collectors.stop();
  assert.equal(attempts, 1);
  assert.equal(f.store.getCursor("source-a", "agent-server-reconcile"), null);
});

test("reconciling a forgotten session does not resurrect a lease or fail the whole source", async (t) => {
  const { startCollectors } = await import("../src/connectors/scheduler.mjs");
  const f = await fixture(t);
  f.store.forgetConversation("source-a", "session-a");
  const collectors = startCollectors({
    sources: f.sources,
    store: f.store,
    connectors: { agent_server: async () => batchFor("source-a") },
    intervalMs: 5,
    signal: new AbortController().signal,
  });
  f.cleanup(() => collectors.stop());
  await waitFor(
    () => f.store.getCursor("source-a", "agent-server-reconcile") !== null,
  );
  await collectors.stop();
  assert.equal(collectors.statuses()[0].state, "ready");
  assert.deepEqual(f.store.getCaptureLeases("source-a"), []);
  assert.equal(f.store.getConversation("source-a", "session-a"), null);
});

test("revoking a root while a read is pending denies the late batch before watermark advancement", async (t) => {
  const { startCollectors } = await import("../src/connectors/scheduler.mjs");
  const f = await fixture(t);
  let release, opened;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const started = new Promise((resolve) => {
    opened = resolve;
  });
  const collectors = startCollectors({
    sources: f.sources,
    store: f.store,
    connectors: {
      agent_server: async () => {
        opened();
        await gate;
        return batchFor("source-a");
      },
    },
    intervalMs: 5,
    signal: new AbortController().signal,
  });
  f.cleanup(() => collectors.stop());
  await started;
  f.store.setSource({ ...f.sources[0], approvedRoots: [] });
  release();
  await waitFor(() => collectors.statuses()[0].lastErrorCode !== null);
  await collectors.stop();
  assert.equal(collectors.statuses()[0].lastErrorCode, "FORBIDDEN");
  assert.equal(f.store.getCursor("source-a", "agent-server-reconcile"), null);
});

test("transient source errors back off by five, ten and thirty seconds", async (t) => {
  const { startCollectors } = await import("../src/connectors/scheduler.mjs");
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  let attempts = 0;
  const collectors = startCollectors({
    sources: f.sources,
    store: f.store,
    connectors: {
      agent_server: async () => {
        attempts++;
        throw new MemoryError("UNAVAILABLE");
      },
    },
    intervalMs: 5000,
    signal: new AbortController().signal,
  });
  f.cleanup(() => collectors.stop());
  await flush();
  assert.equal(attempts, 1);
  for (const [duration, expected] of [
    [5000, 2],
    [10000, 3],
    [30000, 4],
  ]) {
    t.mock.timers.tick(duration - 1);
    await flush();
    assert.equal(attempts, expected - 1);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(attempts, expected);
  }
  await collectors.stop();
});

test("an unsupported read is retried after thirty seconds without losing the committed cursor", async (t) => {
  const { startCollectors } = await import("../src/connectors/scheduler.mjs");
  const f = await fixture(t);
  f.store.ingest("source-a", batchFor("source-a"));
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100000 });
  const cursors = [];
  const collectors = startCollectors({
    sources: f.sources,
    store: f.store,
    connectors: {
      agent_server: async ({ cursor }) => {
        cursors.push(cursor);
        if (cursors.length === 1) throw new MemoryError("UNSUPPORTED_SOURCE");
        return batchFor("source-a");
      },
    },
    intervalMs: 5000,
    signal: new AbortController().signal,
  });
  f.cleanup(() => collectors.stop());

  await flush();
  assert.equal(collectors.statuses()[0].lastErrorCode, "UNSUPPORTED_SOURCE");
  t.mock.timers.tick(29999);
  await flush();
  assert.equal(cursors.length, 1);
  t.mock.timers.tick(1);
  await flush();
  await collectors.stop();

  assert.deepEqual(cursors, ["cursor-source-a", "cursor-source-a"]);
  assert.equal(collectors.statuses()[0].state, "ready");
  assert.equal(collectors.statuses()[0].lastErrorCode, null);
  assert.equal(
    f.store.findMessages({ sourceId: "source-a", sessionId: "session-a" })
      .length,
    1,
  );
});
