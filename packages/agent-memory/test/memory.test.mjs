import test from "node:test";
import assert from "node:assert/strict";
import { memoryFixture, sampleSource, sampleBatch, readerAccess } from "./helpers.mjs";
import { readFile, copyFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { openMemoryStore } from "../src/store.mjs";

const admin = { tokenId: "admin", role: "admin", sourceId: null, sessionGrants: [], allowedProjects: [], allowPersonal: true };
const scope = { kind: "project", projectId: "project-a" };
async function fixture(t) {
  const f = await memoryFixture(t);
  f.store.setSource(sampleSource());
  const batch = sampleBatch();
  f.store.ingest("source-a", batch);
  const ref = Object.fromEntries(["sourceId", "sessionId", "segmentId", "messageId", "revision"].map((key) => [key, batch.messages[0][key]]));
  return { ...f, batch, ref, input: { scope, category: "decision", text: "Use a shared personal memory center", sourceRefs: [ref] } };
}

test("candidate is hidden until admin explicitly confirms it", async (t) => {
  const f = await fixture(t);
  const candidate = f.store.proposeMemory(f.input, readerAccess());
  assert.equal(candidate.status, "candidate");
  assert.deepEqual(f.store.searchMemory(scope, "", readerAccess()), []);
  const confirmed = f.store.changeMemory(candidate.id, { action: "confirm", expectedRevision: candidate.revision }, admin);
  assert.deepEqual(f.store.searchMemory(scope, "shared", readerAccess()).map((memory) => memory.id), [confirmed.id]);
});

test("reader cannot confirm or delete and stale admin revisions conflict", async (t) => {
  const f = await fixture(t);
  const candidate = f.store.proposeMemory(f.input, readerAccess());
  assert.throws(() => f.store.changeMemory(candidate.id, { action: "confirm", expectedRevision: candidate.revision }, readerAccess()), { code: "FORBIDDEN" });
  assert.throws(() => f.store.forgetMemory(candidate.id, candidate.revision, readerAccess()), { code: "FORBIDDEN" });
  f.store.changeMemory(candidate.id, { action: "confirm", expectedRevision: candidate.revision }, admin);
  assert.throws(() => f.store.changeMemory(candidate.id, { action: "edit", expectedRevision: candidate.revision, text: "stale edit" }, admin), { code: "CONFLICT" });
});

test("conflicting proposals remain distinct until the user explicitly supersedes a decision", async (t) => {
  const f = await fixture(t);
  const first = f.store.proposeMemory(f.input, readerAccess());
  const second = f.store.proposeMemory({ ...f.input, text: "Keep agent memory separate" }, readerAccess());
  assert.notEqual(first.id, second.id);
  f.store.changeMemory(first.id, { action: "confirm", expectedRevision: first.revision }, admin);
  const replacement = f.store.changeMemory(second.id, { action: "supersede", expectedRevision: second.revision, supersedesId: first.id }, admin);
  assert.deepEqual(f.store.searchMemory(scope, "", readerAccess()).map((memory) => memory.id), [replacement.id]);
});

test("forgotten and rejected proposals cannot be recreated by repeated submission", async (t) => {
  const f = await fixture(t);
  const candidate = f.store.proposeMemory(f.input, readerAccess());
  f.store.forgetMemory(candidate.id, candidate.revision, admin);
  assert.throws(() => f.store.proposeMemory(f.input, readerAccess()), { code: "CONFLICT" });
  const other = { ...f.input, text: "Rejected artificial decision" };
  const rejected = f.store.proposeMemory(other, readerAccess());
  f.store.changeMemory(rejected.id, { action: "reject", expectedRevision: rejected.revision }, admin);
  assert.throws(() => f.store.proposeMemory(other, readerAccess()), { code: "CONFLICT" });
});

test("deleted evidence erases dependent memory text and reference caches but retains manual memory", async (t) => {
  const f = await fixture(t);
  const candidate = f.store.proposeMemory(f.input, readerAccess());
  f.store.changeMemory(candidate.id, { action: "confirm", expectedRevision: candidate.revision }, admin);
  const manual = f.store.createManualMemory({ scope, category: "preference", text: "User-authored preference" }, admin);
  f.store.forgetConversation("source-a", "session-a");
  assert.deepEqual(f.store.listMemories(scope, "confirmed", admin).map((memory) => memory.id), [manual.id]);
  assert.deepEqual(f.store.listMemories(scope, "invalidated", admin), []);
  assert.throws(() => f.store.proposeMemory(f.input, readerAccess()), { code: "FORBIDDEN" });
});

test("a new source revision invalidates the old confirmed evidence", async (t) => {
  const f = await fixture(t);
  const candidate = f.store.proposeMemory(f.input, readerAccess());
  f.store.changeMemory(candidate.id, { action: "confirm", expectedRevision: candidate.revision }, admin);
  f.batch.messages[0].revision = "r2";
  f.batch.messages[0].text = "Corrected source evidence";
  f.store.ingest("source-a", f.batch);
  assert.deepEqual(f.store.searchMemory(scope, "", readerAccess()), []);
  assert.equal(f.store.listMemories(scope, "invalidated", admin)[0].id, candidate.id);
  assert.throws(() => f.store.proposeMemory(f.input, readerAccess()), { code: "CONFLICT" });
});

test("manual memory is user-authored and evidence-free proposals are forbidden", async (t) => {
  const f = await fixture(t);
  assert.throws(() => f.store.proposeMemory({ ...f.input, sourceRefs: [] }, readerAccess()), { code: "VALIDATION" });
  assert.throws(() => f.store.createManualMemory({ scope, category: "decision", text: "unauthorized" }, readerAccess()), { code: "FORBIDDEN" });
  const manual = f.store.createManualMemory({ scope, category: "preference", text: "Prefer concise answers" }, admin);
  assert.equal(manual.authorship, "user");
  assert.equal(manual.status, "confirmed");
  assert.deepEqual(manual.sourceRefs, []);
});

test("scope and original source/session permissions also govern memory proposals and retrieval", async (t) => {
  const f = await fixture(t);
  for (const denied of [
    { ...f.input, scope: { kind: "project", projectId: "project-b" } },
    { ...f.input, sourceRefs: [{ ...f.ref, sourceId: "source-b" }] },
    { ...f.input, sourceRefs: [{ ...f.ref, sessionId: "other-session" }] },
  ]) assert.throws(() => f.store.proposeMemory(denied, readerAccess()), { code: "FORBIDDEN" });
  const candidate = f.store.proposeMemory(f.input, readerAccess());
  f.store.changeMemory(candidate.id, { action: "confirm", expectedRevision: candidate.revision }, admin);
  f.store.setSource({ ...sampleSource(), approvedSessions: { mode: "selected", sessionIds: [] } });
  assert.deepEqual(f.store.searchMemory(scope, "", readerAccess()), []);
  assert.throws(() => f.store.searchMemory({ kind: "project", projectId: "project-b" }, "", readerAccess()), { code: "FORBIDDEN" });
  const personal = f.store.createManualMemory({ scope: { kind: "personal" }, category: "preference", text: "Personal preference" }, admin);
  assert.deepEqual(f.store.searchMemory({ kind: "personal" }, "", readerAccess()).map((memory) => memory.id), [personal.id]);
  assert.throws(() => f.store.searchMemory({ kind: "personal" }, "", { ...readerAccess(), allowPersonal: false }), { code: "FORBIDDEN" });
});

test("proposal tombstones persist across restart without retaining forgotten text or references", async (t) => {
  const f = await fixture(t);
  const input = { ...f.input, text: "unique-derived-text-to-erase" };
  const candidate = f.store.proposeMemory(input, readerAccess());
  f.store.forgetMemory(candidate.id, candidate.revision, admin);
  f.store.close();
  const path = join(f.directory, "memory.sqlite");
  assert.equal((await readFile(path)).includes(Buffer.from(input.text)), false);
  const reopened = openMemoryStore({ databasePath: path });
  f.cleanup(() => reopened.close());
  assert.throws(() => reopened.proposeMemory(input, readerAccess()), { code: "CONFLICT" });
});

test("repeating an evidence reference cannot bypass a forgotten proposal tombstone", async (t) => {
  const f = await fixture(t);
  const candidate = f.store.proposeMemory(f.input, readerAccess());
  f.store.forgetMemory(candidate.id, candidate.revision, admin);
  assert.throws(() => f.store.proposeMemory({ ...f.input, sourceRefs: [f.ref, f.ref] }, readerAccess()), { code: "CONFLICT" });
});

test("memory scope rejects unknown metadata rather than persisting credential-like fields", async (t) => {
  const f = await fixture(t);
  assert.throws(() => f.store.createManualMemory({ scope: { ...scope, apiKey: "not-public-metadata" }, category: "preference", text: "Manual preference" }, admin), { code: "VALIDATION" });
});

test("deleting source history physically removes derived text from the current database", async (t) => {
  const f = await fixture(t);
  const text = "unique-derived-text-from-forgotten-history";
  f.store.proposeMemory({ ...f.input, text }, readerAccess());
  f.store.forgetConversation("source-a", "session-a");
  f.store.close();
  assert.equal((await readFile(join(f.directory, "memory.sqlite"))).includes(Buffer.from(text)), false);
});

test("schema-v2 upgrade preserves history and leases while adding durable memory storage", async (t) => {
  const f = await memoryFixture(t);
  f.store.close();
  const path = join(f.directory, "memory.sqlite");
  await copyFile(new URL("./fixtures/legacy-v2.sqlite", import.meta.url), path);
  const migrated = openMemoryStore({ databasePath: path });
  f.cleanup(() => migrated.close());
  assert.equal(migrated.findMessages({ query: "artificial" })[0].text, "schema-v2 artificial history");
  assert.equal(migrated.getCaptureLeases("source-a")[0].captureEpochId, "old-epoch");
  const manual = migrated.createManualMemory({ scope, category: "preference", text: "migration preference" }, admin);
  assert.equal(migrated.searchMemory(scope, "", readerAccess())[0].id, manual.id);
  assert.ok((await readdir(f.directory)).some((name) => name.startsWith("memory.sqlite.schema-v2.") && name.endsWith(".sqlite")));
});

test("memory admin and pairing clients drive the real authorized HTTP workflow", async (t) => {
  const { createMemoryAdminClient, createMemoryClient, pairMemoryService } = await import("../src/client.mjs");
  const { createMemoryAuth } = await import("../src/auth.mjs");
  const { startMemoryServer } = await import("../src/server.mjs");
  const f = await fixture(t);
  const auth = createMemoryAuth({ credentialDir: join(f.directory, "credentials") });
  const api = await startMemoryServer({ store: f.store, auth, port: 0 });
  f.cleanup(() => api.close());
  const paired = await pairMemoryService({ baseUrl: api.url, code: (await readFile(auth.pairCodePath, "utf8")).trim() });
  const owner = createMemoryAdminClient({ baseUrl: api.url, token: paired.token });
  assert.equal((await owner.setSource(sampleSource("source-b"))).config.id, "source-b");
  const granted = auth.issueToken(auth.authenticate(paired.token), readerAccess());
  const reader = createMemoryClient({ baseUrl: api.url, token: granted.token });
  const candidate = await reader.proposeMemory(f.input);
  assert.deepEqual(await reader.searchMemory(scope, ""), []);
  assert.equal((await owner.listMemories(scope, "candidate"))[0].id, candidate.id);
  const confirmed = await owner.changeMemory(candidate.id, { action: "confirm", expectedRevision: candidate.revision });
  await assert.rejects(owner.changeMemory(candidate.id, { action: "edit", expectedRevision: candidate.revision, text: "stale HTTP edit" }), { code: "CONFLICT", status: 409 });
  assert.equal((await reader.searchMemory(scope, ""))[0].id, confirmed.id);
  await owner.forgetMemory(confirmed.id, confirmed.revision);
  await assert.rejects(reader.proposeMemory(f.input), { code: "CONFLICT", status: 409 });
  const manual = await owner.createManualMemory({ scope, category: "preference", text: "manual preference" });
  assert.equal(manual.authorship, "user");
  assert.equal((await owner.listSources())[0].config.id, "source-a");
  assert.equal((await owner.pauseSource("source-a", true)).config.enabled, false);
  await owner.revokeToken(granted.tokenId);
  await assert.rejects(reader.searchMemory(scope, ""), { code: "UNAUTHORIZED", status: 401 });
});
