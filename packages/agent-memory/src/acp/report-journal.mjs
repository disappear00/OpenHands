import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

const publicReport = (report) => {
  const fields = [
    "id",
    "sourceId",
    "sessionId",
    "segmentId",
    "captureEpochId",
    "status",
    "reason",
    "occurredAt",
    "lostRefs",
    "coverageRefs",
    "coveredReportIds",
  ];
  return Object.fromEntries(
    fields
      .filter((field) => Object.hasOwn(report, field))
      .map((field) => [field, report[field]]),
  );
};

export function openReportJournal({ path, maxBytes = 65536 }) {
  if (!path || !Number.isInteger(maxBytes) || maxBytes < 256)
    throw new Error("Invalid report journal options");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (!existsSync(path))
    writeFileSync(path, "", { encoding: "utf8", mode: 0o600 });
  const pending = new Map();
  if (existsSync(path)) {
    for (const line of readFileSync(path, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)) {
      try {
        const entry = JSON.parse(line);
        if (entry.op === "append" && entry.report?.id)
          pending.set(entry.report.id, entry.report);
        if (entry.op === "ack" && Array.isArray(entry.reportIds))
          entry.reportIds.forEach((id) => pending.delete(id));
      } catch {
        /* Ignore a torn final line; the next report remains explicit. */
      }
    }
  }
  const appendOperation = (operation) =>
    appendFileSync(path, `${JSON.stringify(operation)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  function append(report) {
    const clean = publicReport(report);
    if (!clean.id || pending.has(clean.id)) return;
    const operation = JSON.stringify({ op: "append", report: clean }) + "\n";
    if (
      Buffer.byteLength(readFileSync(path, "utf8")) +
        Buffer.byteLength(operation) >
      maxBytes
    ) {
      const uncertain = publicReport({
        id: "journal-uncertain",
        sourceId: clean.sourceId,
        sessionId: clean.sessionId,
        segmentId: null,
        captureEpochId: clean.captureEpochId,
        status: "uncertain",
        reason: "journal_overflow",
        occurredAt: new Date().toISOString(),
        lostRefs: [],
        coverageRefs: [],
        coveredReportIds: [],
      });
      if (!pending.has(uncertain.id)) {
        const marker = `${JSON.stringify({ op: "append", report: uncertain })}\n`;
        if (Buffer.byteLength(marker) > maxBytes)
          throw new Error("Report journal maxBytes too small");
        writeFileSync(path, marker, { encoding: "utf8", mode: 0o600 });
        pending.clear();
        pending.set(uncertain.id, uncertain);
      }
      return;
    }
    appendOperation({ op: "append", report: clean });
    pending.set(clean.id, clean);
  }
  function ack(reportIds) {
    const ids = [...new Set(reportIds)].filter((id) => pending.has(id));
    if (!ids.length) return;
    appendOperation({ op: "ack", reportIds: ids });
    ids.forEach((id) => pending.delete(id));
  }
  return Object.freeze({
    append,
    pending: () =>
      [...pending.values()].map((report) => structuredClone(report)),
    ack,
    close() {},
  });
}
