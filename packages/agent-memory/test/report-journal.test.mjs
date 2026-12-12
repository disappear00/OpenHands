import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openReportJournal } from "../src/acp/report-journal.mjs";

const report = (id, status = "gap") => ({
  id,
  sourceId: "source-a",
  sessionId: "session-a",
  segmentId: "live",
  captureEpochId: "epoch",
  status,
  reason: status === "gap" ? "buffer_overflow" : "lease_expired",
  occurredAt: "2026-12-09T00:00:00Z",
  lostRefs: [],
  coverageRefs: [],
  coveredReportIds: [],
});

test("journal persists reports, deduplicates IDs and acknowledges exactly once", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "memory-journal-"));
  const path = join(directory, "reports.jsonl");
  const journal = openReportJournal({ path, maxBytes: 65536 });
  t.after(() => journal.close());
  journal.append(report("gap-1"));
  journal.append(report("gap-1"));
  assert.deepEqual(
    journal.pending().map((entry) => entry.id),
    ["gap-1"],
  );
  journal.ack(["gap-1"]);
  assert.deepEqual(journal.pending(), []);
  assert.equal((await readFile(path, "utf8")).includes("gap-1"), true);
});

test("journal restart resends an unacknowledged gap but never stores message text", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "memory-journal-"));
  const path = join(directory, "reports.jsonl");
  const first = openReportJournal({ path, maxBytes: 65536 });
  first.append({
    ...report("restart-gap"),
    lostRefs: [
      {
        sourceId: "source-a",
        sessionId: "session-a",
        segmentId: "live",
        messageId: "m1",
        revision: "r1",
      },
    ],
    text: "must-not-be-written",
  });
  first.close();
  const second = openReportJournal({ path, maxBytes: 65536 });
  t.after(() => second.close());
  assert.equal(second.pending()[0].id, "restart-gap");
  assert.equal(
    (await readFile(path, "utf8")).includes("must-not-be-written"),
    false,
  );
});

test("journal emits one uncertain marker when its bounded file is full", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "memory-journal-"));
  const journal = openReportJournal({
    path: join(directory, "reports.jsonl"),
    maxBytes: 512,
  });
  t.after(() => journal.close());
  for (let i = 0; i < 20; i++) journal.append(report(`gap-${i}`));
  const pending = journal.pending();
  assert.equal(
    pending.some(
      (entry) =>
        entry.status === "uncertain" && entry.reason === "journal_overflow",
    ),
    true,
  );
  assert.equal(new Set(pending.map((entry) => entry.id)).size, pending.length);
});
