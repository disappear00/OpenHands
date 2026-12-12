import test from "node:test";
import assert from "node:assert/strict";
import { copyFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { openMemoryStore } from "../src/store.mjs";
import { memoryFixture, sampleSource } from "./helpers.mjs";

test("schema-v1 migration preserves real stored history and creates a recovery backup", async (t) => {
  const f = await memoryFixture(t);
  f.store.close();
  const path = join(f.directory, "memory.sqlite");
  await copyFile(new URL("./fixtures/legacy-v1.sqlite", import.meta.url), path);
  const migrated = openMemoryStore({ databasePath: path });
  f.cleanup(() => migrated.close());
  assert.equal(
    migrated.findMessages({ query: "记忆" })[0].text,
    "旧版人工测试记忆",
  );
  assert.deepEqual(migrated.getCaptureLeases("source-a"), []);
  assert.ok(
    (await readdir(f.directory)).some(
      (name) =>
        name.startsWith("memory.sqlite.schema-v1.") && name.endsWith(".sqlite"),
    ),
  );
});

test("capture lease survives connection close and reopen", async (t) => {
  const f = await memoryFixture(t);
  f.store.setSource(sampleSource());
  f.store.registerCaptureLease({
    sourceId: "source-a",
    sessionId: "session-a",
    captureEpochId: "epoch",
    lastHeartbeatAt: 1000,
    expiresAt: 16000,
  });
  f.store.close();
  const reopened = openMemoryStore({
    databasePath: join(f.directory, "memory.sqlite"),
  });
  f.cleanup(() => reopened.close());
  assert.equal(reopened.getCaptureLeases("source-a")[0].expiresAt, 16000);
});

test("forgetting a capture session removes its lease so it cannot poison source completeness", async (t) => {
  const f = await memoryFixture(t);
  f.store.setSource(sampleSource());
  f.store.registerCaptureLease({
    sourceId: "source-a",
    sessionId: "session-a",
    captureEpochId: "epoch",
    lastHeartbeatAt: 1000,
    expiresAt: 16000,
  });
  f.store.forgetConversation("source-a", "session-a");
  assert.deepEqual(f.store.getCaptureLeases("source-a"), []);
});
