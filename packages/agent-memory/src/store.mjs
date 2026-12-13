import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID, randomBytes, randomInt, createHmac } from "node:crypto";
import { MemoryError } from "./client.mjs";
import { authorizeConversation } from "./search.mjs";
import {
  companionSettingsValid,
  normalizeCompanionSettings,
} from "./emotional/settings.mjs";
import {
  initialMichoPersonality,
  michoBindingKey,
  applyMichoDecision,
  MICHO_RELATIONSHIP_DIMENSIONS,
  michoNextReviewAt,
  MICHO_MAX_COOLDOWN_MS,
  parseMichoCooldownRequest,
} from "./emotional/personality-state.mjs";

const id = (value) => typeof value === "string" && value.length > 0;
const parse = (row) => (row ? JSON.parse(row.data) : null);
const key = (ref) => [
  ref.sourceId,
  ref.sessionId,
  ref.segmentId,
  ref.messageId,
];

const LEASE_SCHEMA = `CREATE TABLE capture_leases (
  source_id TEXT NOT NULL, session_id TEXT NOT NULL, epoch_id TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(source_id,session_id,epoch_id), FOREIGN KEY(source_id) REFERENCES sources(id)
);`;
const MESSAGE_CHANGE_SCHEMA = `
CREATE TABLE IF NOT EXISTS message_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL, session_id TEXT NOT NULL, segment_id TEXT NOT NULL,
  message_id TEXT NOT NULL, revision TEXT NOT NULL, change_kind TEXT NOT NULL,
  ingestion_mode TEXT NOT NULL, completion TEXT NOT NULL, created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', consumer_id TEXT, lease_id TEXT,
  lease_expires_at INTEGER, next_attempt_at INTEGER NOT NULL DEFAULT 0,
  attempt INTEGER NOT NULL DEFAULT 0,
  UNIQUE(source_id,session_id,segment_id,message_id,revision,change_kind),
  FOREIGN KEY(source_id) REFERENCES sources(id)
);`;
const EMOTION_SCHEMA = `
CREATE TABLE IF NOT EXISTS emotion_observations (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL, session_id TEXT NOT NULL, segment_id TEXT NOT NULL,
  message_id TEXT NOT NULL, revision TEXT NOT NULL, analyzer_version TEXT NOT NULL,
  status TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL,
  data TEXT NOT NULL,
  UNIQUE(source_id,session_id,segment_id,message_id,revision,analyzer_version),
  FOREIGN KEY(source_id) REFERENCES sources(id)
);
CREATE TABLE IF NOT EXISTS care_intents (
  id TEXT PRIMARY KEY, observation_id TEXT NOT NULL UNIQUE,
  source_id TEXT NOT NULL, session_id TEXT NOT NULL, segment_id TEXT NOT NULL,
  message_id TEXT NOT NULL, revision TEXT NOT NULL, status TEXT NOT NULL,
  not_before INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  consumer_id TEXT, lease_id TEXT, lease_expires_at INTEGER,
  attempt INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  FOREIGN KEY(source_id) REFERENCES sources(id),
  FOREIGN KEY(observation_id) REFERENCES emotion_observations(id)
);
CREATE TABLE IF NOT EXISTS companion_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
`;
const MEMORY_SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY,proposal_key TEXT UNIQUE,data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS proposal_tombstones (identity TEXT PRIMARY KEY);
`;
const COMPANION_SCHEMA = `
CREATE TABLE IF NOT EXISTS companion_events (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL, session_id TEXT NOT NULL,
  user_message_id TEXT NOT NULL, answer_message_id TEXT NOT NULL,
  status TEXT NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL,
  UNIQUE(source_id,session_id,answer_message_id),
  FOREIGN KEY(source_id,session_id) REFERENCES conversations(source_id,session_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS companion_events_session ON companion_events(source_id,session_id,created_at);
`;
const PERSONALITY_SCHEMA = `
CREATE TABLE IF NOT EXISTS micho_timeline (
  id TEXT PRIMARY KEY, binding_key TEXT NOT NULL, event_key TEXT NOT NULL,
  source_id TEXT NOT NULL, session_id TEXT NOT NULL, status TEXT NOT NULL,
  created_at TEXT NOT NULL, data TEXT NOT NULL,
  UNIQUE(binding_key,event_key)
);
CREATE INDEX IF NOT EXISTS micho_timeline_binding ON micho_timeline(binding_key,created_at);
CREATE INDEX IF NOT EXISTS micho_timeline_source ON micho_timeline(source_id,session_id);
`;

const SCHEMA = `
CREATE TABLE sources (id TEXT PRIMARY KEY, connection_id TEXT NOT NULL UNIQUE, data TEXT NOT NULL);
CREATE TABLE conversations (
  source_id TEXT NOT NULL, session_id TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(source_id,session_id), FOREIGN KEY(source_id) REFERENCES sources(id)
);
CREATE TABLE segments (
  source_id TEXT NOT NULL, session_id TEXT NOT NULL, id TEXT NOT NULL,
  epoch_id TEXT NOT NULL, archived INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(source_id,session_id,id), UNIQUE(source_id,session_id,epoch_id),
  FOREIGN KEY(source_id,session_id) REFERENCES conversations(source_id,session_id) ON DELETE CASCADE
);
CREATE TABLE messages (
  row_id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL, session_id TEXT NOT NULL, segment_id TEXT NOT NULL,
  message_id TEXT NOT NULL, revision TEXT NOT NULL, text TEXT NOT NULL, data TEXT NOT NULL,
  UNIQUE(source_id,session_id,segment_id,message_id),
  FOREIGN KEY(source_id,session_id,segment_id) REFERENCES segments(source_id,session_id,id) ON DELETE CASCADE
);
CREATE TABLE revisions (
  source_id TEXT NOT NULL, session_id TEXT NOT NULL, segment_id TEXT NOT NULL,
  message_id TEXT NOT NULL, revision TEXT NOT NULL,
  PRIMARY KEY(source_id,session_id,segment_id,message_id,revision),
  FOREIGN KEY(source_id,session_id,segment_id) REFERENCES segments(source_id,session_id,id) ON DELETE CASCADE
);
CREATE VIRTUAL TABLE messages_fts USING fts5(text, tokenize='trigram');
CREATE TABLE cursors (
  source_id TEXT NOT NULL, stream_id TEXT NOT NULL, cursor TEXT,
  PRIMARY KEY(source_id,stream_id), FOREIGN KEY(source_id) REFERENCES sources(id)
);
CREATE TABLE tombstones (
  source_id TEXT NOT NULL, session_id TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY(source_id,session_id)
);
CREATE TABLE capture_reports (
  source_id TEXT NOT NULL, id TEXT NOT NULL, session_id TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(source_id,id), FOREIGN KEY(source_id,session_id) REFERENCES conversations(source_id,session_id) ON DELETE CASCADE
);
${LEASE_SCHEMA}
${MEMORY_SCHEMA}
${MESSAGE_CHANGE_SCHEMA}
${EMOTION_SCHEMA}
${COMPANION_SCHEMA}
${PERSONALITY_SCHEMA}
PRAGMA user_version=7;
`;

/** One connection owns the store and holds an exclusive instance lease. */
export function openMemoryStore({
  databasePath,
  chooseDirectMessage = () => randomInt(2) === 0,
}) {
  if (!id(databasePath)) throw new MemoryError("VALIDATION");
  if (databasePath !== ":memory:")
    mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  let db;
  try {
    db = new DatabaseSync(databasePath, { timeout: 100 });
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (version > 7) throw new MemoryError("UNSUPPORTED_SOURCE");
    db.exec(
      "PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA journal_mode=WAL; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;",
    );
    if (version === 0) db.exec(SCHEMA);
    if (version === 1 || version === 2 || version === 3 || version === 4) {
      db.exec("COMMIT");
      db.prepare("VACUUM INTO ?").run(
        `${databasePath}.schema-v${version}.${randomUUID()}.sqlite`,
      );
      db.exec("BEGIN EXCLUSIVE");
      if (version === 1) db.exec(LEASE_SCHEMA);
      if (version === 1 || version === 2) db.exec(MEMORY_SCHEMA);
      else if (version === 3)
        db.exec(
          `${MESSAGE_CHANGE_SCHEMA}${EMOTION_SCHEMA} PRAGMA user_version=5;`,
        );
      else db.exec(`${EMOTION_SCHEMA} PRAGMA user_version=5;`);
    }
    if (version > 0 && version < 6)
      db.exec(`${COMPANION_SCHEMA} PRAGMA user_version=6;`);
    if (version > 0 && version < 7) {
      db.exec(
        `${MESSAGE_CHANGE_SCHEMA}${EMOTION_SCHEMA}${PERSONALITY_SCHEMA} PRAGMA user_version=7;`,
      );
      db.exec(
        "INSERT OR REPLACE INTO companion_meta(key,value) SELECT 'micho-analysis-watermark',CAST(coalesce(max(row_id),0) AS TEXT) FROM messages;",
      );
    }
    db.exec("COMMIT");
    db.prepare(
      "INSERT OR IGNORE INTO memory_meta(key,value) VALUES('proposal-secret',?)",
    ).run(randomBytes(32).toString("hex"));
  } catch (error) {
    try {
      db?.exec("ROLLBACK");
    } catch {
      /* No active transaction. */
    }
    db?.close();
    if (error instanceof MemoryError) throw error;
    if (
      error?.errcode === 5 ||
      error?.errcode === 6 ||
      String(error?.message).includes("locked")
    )
      throw new MemoryError("CONFLICT");
    throw new MemoryError("UNAVAILABLE");
  }
  let closed = false;
  const statement = (sql) => {
    if (closed) throw new MemoryError("UNAVAILABLE");
    return db.prepare(sql);
  };
  const removed = (sourceId, sessionId) =>
    Boolean(
      statement(
        "SELECT 1 FROM tombstones WHERE source_id=? AND session_id=?",
      ).get(sourceId, sessionId),
    );
  const source = (sourceId) =>
    parse(statement("SELECT data FROM sources WHERE id=?").get(sourceId));
  const conversation = (sourceId, sessionId) =>
    parse(
      statement(
        "SELECT data FROM conversations WHERE source_id=? AND session_id=?",
      ).get(sourceId, sessionId),
    );
  const permittedSession = (config, sessionId) =>
    config?.enabled &&
    (config.approvedSessions?.mode === "all" ||
      (config.approvedSessions?.mode === "selected" &&
        config.approvedSessions.sessionIds.includes(sessionId)));

  function transaction(action) {
    if (closed) throw new MemoryError("UNAVAILABLE");
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      if (error instanceof MemoryError) throw error;
      throw new MemoryError("VALIDATION");
    }
  }

  function verifyOrigin(config, sourceId, value) {
    if (value?.sourceId !== sourceId || !id(value.sessionId))
      throw new MemoryError("VALIDATION");
    if (!permittedSession(config, value.sessionId))
      throw new MemoryError("FORBIDDEN");
  }

  function setSource(config) {
    if (
      !id(config?.id) ||
      !id(config.connectionId) ||
      !["all", "selected"].includes(config.approvedSessions?.mode)
    )
      throw new MemoryError("VALIDATION");
    if (
      config.approvedSessions.mode === "selected" &&
      (!Array.isArray(config.approvedSessions.sessionIds) ||
        !config.approvedSessions.sessionIds.every(id))
    )
      throw new MemoryError("VALIDATION");
    const current = source(config.id);
    const sameConnection = statement(
      "SELECT id FROM sources WHERE connection_id=?",
    ).get(config.connectionId);
    if (
      (current && current.connectionId !== config.connectionId) ||
      (sameConnection && sameConnection.id !== config.id)
    )
      throw new MemoryError("CONFLICT");
    statement(
      "INSERT INTO sources(id,connection_id,data) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
    ).run(config.id, config.connectionId, JSON.stringify(config));
    retractMichoEvidence(
      (event) =>
        event.userRef.sourceId === config.id && !michoEvidenceAvailable(event),
    );
    return source(config.id);
  }

  function ingest(sourceId, input) {
    const config = source(sourceId);
    if (!config?.enabled) throw new MemoryError("FORBIDDEN");
    if (
      !id(input?.streamId) ||
      !(input.nextCursor === null || typeof input.nextCursor === "string") ||
      !["conversations", "segments", "messages", "captureReports"].every(
        (field) => Array.isArray(input[field]),
      ) ||
      input.messages.length > 100
    )
      throw new MemoryError("VALIDATION");
    return transaction(() => {
      const result = {
        inserted: 0,
        updated: 0,
        skipped: 0,
        acceptedCursor: input.nextCursor,
      };
      for (const item of input.conversations) {
        verifyOrigin(config, sourceId, item);
        if (removed(sourceId, item.sessionId)) continue;
        if (
          !["personal", "project", "unmapped"].includes(item.scopeMapping) ||
          typeof item.title !== "string" ||
          typeof item.cwd !== "string"
        )
          throw new MemoryError("VALIDATION");
        if (item.scopeMapping === "project" && !id(item.projectId))
          throw new MemoryError("VALIDATION");
        statement(
          "INSERT INTO conversations(source_id,session_id,data) VALUES(?,?,?) ON CONFLICT(source_id,session_id) DO UPDATE SET data=excluded.data",
        ).run(sourceId, item.sessionId, JSON.stringify(item));
      }
      for (const item of input.segments) {
        verifyOrigin(config, sourceId, item);
        if (removed(sourceId, item.sessionId)) continue;
        if (
          !id(item.id) ||
          !id(item.captureEpochId) ||
          !["live", "replay"].includes(item.kind) ||
          typeof item.archived !== "boolean" ||
          !conversation(sourceId, item.sessionId)
        )
          throw new MemoryError("VALIDATION");
        const current = statement(
          "SELECT data FROM segments WHERE source_id=? AND session_id=? AND id=?",
        ).get(sourceId, item.sessionId, item.id);
        if (
          current &&
          (parse(current).captureEpochId !== item.captureEpochId ||
            parse(current).kind !== item.kind ||
            parse(current).archived !== item.archived)
        )
          throw new MemoryError("CONFLICT");
        const epoch = statement(
          "SELECT id FROM segments WHERE source_id=? AND session_id=? AND epoch_id=?",
        ).get(sourceId, item.sessionId, item.captureEpochId);
        if (epoch && epoch.id !== item.id) throw new MemoryError("CONFLICT");
        statement(
          "INSERT OR IGNORE INTO segments(source_id,session_id,id,epoch_id,archived,data) VALUES(?,?,?,?,?,?)",
        ).run(
          sourceId,
          item.sessionId,
          item.id,
          item.captureEpochId,
          Number(item.archived),
          JSON.stringify(item),
        );
      }
      for (const raw of input.messages) {
        verifyOrigin(config, sourceId, raw);
        if (removed(sourceId, raw.sessionId)) {
          result.skipped++;
          continue;
        }
        if (
          !["segmentId", "messageId", "revision"].every((field) =>
            id(raw[field]),
          ) ||
          typeof raw.text !== "string" ||
          !["user", "assistant"].includes(raw.role) ||
          !id(raw.capturedAt)
        )
          throw new MemoryError("VALIDATION");
        if (
          !statement(
            "SELECT 1 FROM segments WHERE source_id=? AND session_id=? AND id=?",
          ).get(sourceId, raw.sessionId, raw.segmentId)
        )
          throw new MemoryError("VALIDATION");
        const item = {};
        for (const field of [
          "sourceId",
          "sessionId",
          "segmentId",
          "messageId",
          "revision",
          "role",
          "text",
          "sourceTime",
          "capturedAt",
          "identityKind",
          "parentMessageId",
          "branchId",
          "historyKind",
          "ingestionMode",
          "completion",
          "turnComplete",
        ])
          item[field] = raw[field];
        item.ingestionMode = item.ingestionMode ?? "unknown";
        item.completion = item.completion ?? "unknown";
        if (
          !["live", "initial_sync", "backfill", "unknown"].includes(
            item.ingestionMode,
          ) ||
          !["complete", "incomplete", "unknown"].includes(item.completion)
        )
          throw new MemoryError("VALIDATION");
        item.capturedAt = new Date(raw.capturedAt).toISOString();
        item.sourceTime =
          raw.sourceTime === null
            ? null
            : new Date(raw.sourceTime).toISOString();
        const ids = key(item);
        const current = statement(
          "SELECT row_id,revision,text,data FROM messages WHERE source_id=? AND session_id=? AND segment_id=? AND message_id=?",
        ).get(...ids);
        const seen = statement(
          "SELECT 1 FROM revisions WHERE source_id=? AND session_id=? AND segment_id=? AND message_id=? AND revision=?",
        ).get(...ids, item.revision);
        if (seen) {
          if (current?.revision === item.revision && current.text !== item.text)
            throw new MemoryError("CONFLICT");
          // An ACP/MessageEvent can be collected while the agent is still
          // running, then become the final answer without a new text revision.
          // Keep its original live/backfill provenance; only promote completion.
          if (
            current?.revision === item.revision &&
            item.turnComplete === true &&
            parse(current).turnComplete !== true
          ) {
            const completed = {
              ...parse(current),
              turnComplete: true,
              completion: "complete",
            };
            statement("UPDATE messages SET data=? WHERE row_id=?").run(
              JSON.stringify(completed),
              current.row_id,
            );
            statement(
              "INSERT OR IGNORE INTO message_changes(source_id,session_id,segment_id,message_id,revision,change_kind,ingestion_mode,completion,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
            ).run(
              ...ids,
              item.revision,
              "completed",
              completed.ingestionMode,
              "complete",
              item.capturedAt,
            );
            result.updated++;
            continue;
          }
          result.skipped++;
          continue;
        }
        let rowId;
        if (current) {
          invalidateEvidence(item);
          invalidateEmotionEvidence(item);
          retractMichoEvidence((event) =>
            [event.userRef, event.answerRef]
              .filter(Boolean)
              .some(
                (ref) =>
                  key(ref).every((part, index) => part === key(item)[index]) &&
                  ref.revision !== item.revision,
              ),
          );
          for (const row of statement(
            "SELECT id,data FROM companion_events WHERE source_id=? AND session_id=? AND (user_message_id=? OR answer_message_id=?)",
          ).all(sourceId, item.sessionId, item.messageId, item.messageId)) {
            const event = parse(row);
            event.status = "retracted";
            event.response = null;
            event.reason = "evidence_changed";
            statement(
              "UPDATE companion_events SET status='retracted',data=? WHERE id=?",
            ).run(JSON.stringify(event), row.id);
          }
          rowId = current.row_id;
          statement(
            "UPDATE messages SET revision=?,text=?,data=? WHERE row_id=?",
          ).run(item.revision, item.text, JSON.stringify(item), rowId);
          statement("DELETE FROM messages_fts WHERE rowid=?").run(rowId);
          result.updated++;
          statement(
            "INSERT OR IGNORE INTO message_changes(source_id,session_id,segment_id,message_id,revision,change_kind,ingestion_mode,completion,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
          ).run(
            ...ids,
            item.revision,
            "updated",
            item.ingestionMode,
            item.completion,
            item.capturedAt,
          );
        } else {
          rowId = statement(
            "INSERT INTO messages(source_id,session_id,segment_id,message_id,revision,text,data) VALUES(?,?,?,?,?,?,?)",
          ).run(
            ...ids,
            item.revision,
            item.text,
            JSON.stringify(item),
          ).lastInsertRowid;
          result.inserted++;
          statement(
            "INSERT OR IGNORE INTO message_changes(source_id,session_id,segment_id,message_id,revision,change_kind,ingestion_mode,completion,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
          ).run(
            ...ids,
            item.revision,
            "inserted",
            item.ingestionMode,
            item.completion,
            item.capturedAt,
          );
        }
        statement("INSERT INTO messages_fts(rowid,text) VALUES(?,?)").run(
          rowId,
          item.text,
        );
        statement(
          "INSERT INTO revisions(source_id,session_id,segment_id,message_id,revision) VALUES(?,?,?,?,?)",
        ).run(...ids, item.revision);
      }
      for (const report of input.captureReports) {
        verifyOrigin(config, sourceId, report);
        if (removed(sourceId, report.sessionId)) continue;
        if (
          !id(report.id) ||
          !conversation(sourceId, report.sessionId) ||
          !["gap", "uncertain", "complete"].includes(report.status) ||
          ![
            "buffer_overflow",
            "relay_exit",
            "journal_overflow",
            "lease_expired",
            "verified_backfill",
          ].includes(report.reason)
        )
          throw new MemoryError("VALIDATION");
        const normalized = {};
        for (const field of [
          "id",
          "sourceId",
          "sessionId",
          "segmentId",
          "captureEpochId",
          "status",
          "reason",
          "occurredAt",
          "coveredReportIds",
        ])
          normalized[field] = report[field];
        for (const field of ["lostRefs", "coverageRefs"]) {
          if (!Array.isArray(report[field]))
            throw new MemoryError("VALIDATION");
          normalized[field] = report[field].map((ref) => {
            if (
              ref.sourceId !== sourceId ||
              ref.sessionId !== report.sessionId ||
              ![...key(ref), ref.revision].every(id)
            )
              throw new MemoryError("FORBIDDEN");
            return {
              sourceId: ref.sourceId,
              sessionId: ref.sessionId,
              segmentId: ref.segmentId,
              messageId: ref.messageId,
              revision: ref.revision,
            };
          });
        }
        if (
          !Array.isArray(normalized.coveredReportIds) ||
          !normalized.coveredReportIds.every(id)
        )
          throw new MemoryError("VALIDATION");
        const existing = parse(
          statement(
            "SELECT data FROM capture_reports WHERE source_id=? AND id=?",
          ).get(sourceId, report.id),
        );
        if (existing) {
          if (JSON.stringify(existing) !== JSON.stringify(normalized))
            throw new MemoryError("CONFLICT");
          continue;
        }
        if (report.status === "complete") {
          if (!report.coveredReportIds.length)
            throw new MemoryError("CONFLICT");
          const covered = new Set(
            normalized.coverageRefs.map((ref) => JSON.stringify(ref)),
          );
          for (const reportId of report.coveredReportIds) {
            const lost = parse(
              statement(
                "SELECT data FROM capture_reports WHERE source_id=? AND id=?",
              ).get(sourceId, reportId),
            );
            if (
              !lost ||
              lost.status === "complete" ||
              !lost.lostRefs?.length ||
              lost.sessionId !== report.sessionId ||
              !lost.lostRefs.every(
                (ref) => covered.has(JSON.stringify(ref)) && getMessage(ref),
              )
            )
              throw new MemoryError("CONFLICT");
          }
        }
        statement(
          "INSERT INTO capture_reports(source_id,id,session_id,data) VALUES(?,?,?,?)",
        ).run(
          sourceId,
          report.id,
          report.sessionId,
          JSON.stringify(normalized),
        );
      }
      statement(
        "INSERT INTO cursors(source_id,stream_id,cursor) VALUES(?,?,?) ON CONFLICT(source_id,stream_id) DO UPDATE SET cursor=excluded.cursor",
      ).run(sourceId, input.streamId, input.nextCursor);
      return result;
    });
  }

  function getMessage(ref) {
    if (!ref || !key(ref).every(id) || !id(ref.revision))
      throw new MemoryError("VALIDATION");
    return parse(
      statement(
        "SELECT data FROM messages WHERE source_id=? AND session_id=? AND segment_id=? AND message_id=? AND revision=?",
      ).get(...key(ref), ref.revision),
    );
  }

  function findMessages({
    query = "",
    sourceId,
    sessionId,
    segmentId,
    messageId,
    projectId,
    agentIdentityId,
    agentName,
    includeArchivedSegments = false,
    includeArchivedBranches = false,
    limit = 100,
    grants,
    from,
    to,
    after,
    sort = "recent",
  } = {}) {
    if (
      typeof query !== "string" ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 1000
    )
      throw new MemoryError("VALIDATION");
    if (grants?.length === 0) return [];
    const clauses = [];
    const args = [];
    let ftsJoin = "";
    if (query) {
      if ([...query].length >= 3) {
        ftsJoin = "JOIN messages_fts ON messages_fts.rowid=m.row_id";
        clauses.push("messages_fts MATCH ?");
        args.push(`"${query.replaceAll('"', '""')}"`);
      } else {
        clauses.push("instr(lower(m.text),lower(?))>0");
        args.push(query);
      }
    }
    for (const [column, value] of [
      ["source_id", sourceId],
      ["session_id", sessionId],
      ["segment_id", segmentId],
      ["message_id", messageId],
    ]) {
      if (value !== undefined) {
        clauses.push(`m.${column}=?`);
        args.push(value);
      }
    }
    if (projectId !== undefined) {
      clauses.push("json_extract(c.data,'$.projectId')=?");
      args.push(projectId);
    }
    if (agentIdentityId !== undefined) {
      clauses.push(
        "coalesce(json_extract(c.data,'$.agentIdentity.id'),json_extract(origin.data,'$.agentIdentity.id'))=?",
      );
      args.push(agentIdentityId);
    }
    if (agentName !== undefined) {
      clauses.push(
        "coalesce(json_extract(c.data,'$.agentIdentity.name'),json_extract(origin.data,'$.agentIdentity.name'))=?",
      );
      args.push(agentName);
    }
    const time =
      "coalesce(json_extract(m.data,'$.sourceTime'),json_extract(m.data,'$.capturedAt'))";
    if (from) {
      clauses.push(`${time}>=?`);
      args.push(from);
    }
    if (to) {
      clauses.push(`${time}<?`);
      args.push(to);
    }
    if (grants) {
      const choices = [];
      for (const grant of grants) {
        const parts = ["m.source_id=?"];
        const values = [grant.sourceId];
        if (grant.sessions.mode === "selected") {
          if (!grant.sessions.sessionIds.length) continue;
          parts.push(
            `m.session_id IN (${grant.sessions.sessionIds.map(() => "?").join(",")})`,
          );
          values.push(...grant.sessions.sessionIds);
        }
        const scopes = [];
        if (grant.allowPersonal)
          scopes.push("json_extract(c.data,'$.scopeMapping')='personal'");
        if (grant.allowUnmapped)
          scopes.push("json_extract(c.data,'$.scopeMapping')='unmapped'");
        if (grant.projects.length) {
          scopes.push(
            `(json_extract(c.data,'$.scopeMapping')='project' AND json_extract(c.data,'$.projectId') IN (${grant.projects.map(() => "?").join(",")}))`,
          );
          values.push(...grant.projects);
        }
        if (!scopes.length) continue;
        parts.push(`(${scopes.join(" OR ")})`);
        choices.push(`(${parts.join(" AND ")})`);
        args.push(...values);
      }
      if (!choices.length) return [];
      clauses.push(`(${choices.join(" OR ")})`);
    }
    if (!includeArchivedSegments) clauses.push("s.archived=0");
    if (!includeArchivedBranches)
      clauses.push(
        "(json_extract(c.data,'$.activeBranchId') IS NULL OR json_extract(m.data,'$.branchId')=json_extract(c.data,'$.activeBranchId'))",
      );
    const relevant = sort === "relevance" && Boolean(ftsJoin);
    const rank = relevant ? "bm25(messages_fts)" : "0";
    if (after) {
      if (relevant) {
        clauses.push(`(${rank}>? OR (${rank}=? AND m.row_id<?))`);
        args.push(after.score, after.score, after.rowId);
      } else {
        clauses.push(`(${time}<? OR (${time}=? AND m.row_id<?))`);
        args.push(after.time, after.time, after.rowId);
      }
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const order = relevant
      ? `${rank} ASC,m.row_id DESC`
      : `${time} DESC,m.row_id DESC`;
    return statement(
      `SELECT m.data,m.row_id,${time} AS effective_time,${rank} AS score,s.archived FROM messages m JOIN segments s ON s.source_id=m.source_id AND s.session_id=m.session_id AND s.id=m.segment_id JOIN conversations c ON c.source_id=m.source_id AND c.session_id=m.session_id JOIN sources origin ON origin.id=m.source_id ${ftsJoin} ${where} ORDER BY ${order} LIMIT ?`,
    )
      .all(...args, limit)
      .map((row) => ({
        ...parse(row),
        rowId: row.row_id,
        effectiveTime: row.effective_time,
        score: row.score,
        archived: Boolean(row.archived),
      }));
  }

  function forgetConversation(sourceId, sessionId) {
    if (!id(sourceId) || !id(sessionId)) throw new MemoryError("VALIDATION");
    transaction(() => {
      const bindings = statement(
        "SELECT DISTINCT binding_key FROM micho_timeline WHERE source_id=? AND session_id=?",
      ).all(sourceId, sessionId);
      for (const row of bindings) storedMichoPersonality(row.binding_key);
      statement(
        "DELETE FROM micho_timeline WHERE source_id=? AND session_id=?",
      ).run(sourceId, sessionId);
      for (const row of bindings) rebuildMichoPersonality(row.binding_key);
      for (const row of statement(
        "SELECT id,proposal_key,data FROM memories",
      ).all()) {
        if (
          parse(row).sourceRefs.some(
            (ref) => ref.sourceId === sourceId && ref.sessionId === sessionId,
          )
        )
          eraseMemory(row);
      }
      statement(
        "DELETE FROM care_intents WHERE source_id=? AND session_id=?",
      ).run(sourceId, sessionId);
      statement(
        "DELETE FROM emotion_observations WHERE source_id=? AND session_id=?",
      ).run(sourceId, sessionId);
      const rows = statement(
        "SELECT row_id,segment_id,message_id,revision,data FROM messages WHERE source_id=? AND session_id=?",
      ).all(sourceId, sessionId);
      for (const row of rows) {
        const value = parse(row);
        statement(
          "INSERT OR IGNORE INTO message_changes(source_id,session_id,segment_id,message_id,revision,change_kind,ingestion_mode,completion,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        ).run(
          sourceId,
          sessionId,
          row.segment_id,
          row.message_id,
          row.revision,
          "deleted",
          value.ingestionMode ?? "unknown",
          value.completion ?? "unknown",
          new Date().toISOString(),
        );
      }
      for (const row of rows)
        statement("DELETE FROM messages_fts WHERE rowid=?").run(row.row_id);
      statement(
        "DELETE FROM conversations WHERE source_id=? AND session_id=?",
      ).run(sourceId, sessionId);
      statement(
        "DELETE FROM capture_leases WHERE source_id=? AND session_id=?",
      ).run(sourceId, sessionId);
      statement(
        "INSERT OR IGNORE INTO tombstones(source_id,session_id,created_at) VALUES(?,?,?)",
      ).run(sourceId, sessionId, new Date().toISOString());
    });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  function changeValue(row) {
    return {
      id: row.id,
      ref: {
        sourceId: row.source_id,
        sessionId: row.session_id,
        segmentId: row.segment_id,
        messageId: row.message_id,
        revision: row.revision,
      },
      changeKind: row.change_kind,
      ingestionMode: row.ingestion_mode,
      completion: row.completion,
      createdAt: row.created_at,
    };
  }

  function listMessageChanges({ after = 0, limit = 100, status } = {}) {
    if (
      !Number.isInteger(after) ||
      after < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 1000
    )
      throw new MemoryError("VALIDATION");
    if (
      status !== undefined &&
      !["pending", "processing", "done", "failed"].includes(status)
    )
      throw new MemoryError("VALIDATION");
    const rows = statement(
      `SELECT id,source_id,session_id,segment_id,message_id,revision,change_kind,ingestion_mode,completion,created_at FROM message_changes WHERE id>? ${status ? "AND status=?" : ""} ORDER BY id LIMIT ?`,
    ).all(...(status ? [after, status, limit] : [after, limit]));
    return rows.map(changeValue);
  }

  function claimMessageChanges({
    consumerId,
    now = Date.now(),
    leaseMs = 15000,
    limit = 10,
  } = {}) {
    if (
      !id(consumerId) ||
      !Number.isFinite(now) ||
      !Number.isInteger(leaseMs) ||
      leaseMs < 1 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new MemoryError("VALIDATION");
    return transaction(() => {
      const rows = statement(
        "SELECT id,source_id,session_id,segment_id,message_id,revision,change_kind,ingestion_mode,completion,created_at,attempt FROM message_changes WHERE ((status='pending' AND next_attempt_at<=?) OR (status='processing' AND lease_expires_at<=?)) ORDER BY id LIMIT ?",
      ).all(now, now, limit);
      return rows.map((row) => {
        const leaseId = randomUUID();
        const attempt = row.attempt + 1;
        statement(
          "UPDATE message_changes SET status='processing',consumer_id=?,lease_id=?,lease_expires_at=?,attempt=? WHERE id=?",
        ).run(consumerId, leaseId, now + leaseMs, attempt, row.id);
        return {
          change: changeValue(row),
          leaseId,
          attempt,
          leaseExpiresAt: now + leaseMs,
        };
      });
    });
  }

  function finishMessageChange({
    consumerId,
    changeId,
    leaseId,
    status = "done",
    now = Date.now(),
    retryAfterMs = 1000,
    maxAttempts = 3,
  } = {}) {
    if (
      !id(consumerId) ||
      !Number.isInteger(changeId) ||
      changeId < 1 ||
      !id(leaseId) ||
      !["done", "failed"].includes(status) ||
      !Number.isFinite(now) ||
      !Number.isInteger(retryAfterMs) ||
      retryAfterMs < 0 ||
      !Number.isInteger(maxAttempts) ||
      maxAttempts < 1
    )
      throw new MemoryError("VALIDATION");
    return transaction(() => {
      const row = statement(
        "SELECT status,attempt FROM message_changes WHERE id=? AND consumer_id=? AND lease_id=?",
      ).get(changeId, consumerId, leaseId);
      if (!row || row.status !== "processing")
        throw new MemoryError("CONFLICT");
      const finalStatus =
        status === "failed" && row.attempt < maxAttempts ? "pending" : status;
      statement(
        "UPDATE message_changes SET status=?,consumer_id=NULL,lease_id=NULL,lease_expires_at=NULL,next_attempt_at=? WHERE id=?",
      ).run(
        finalStatus,
        finalStatus === "pending" ? now + retryAfterMs : 0,
        changeId,
      );
      return finalStatus;
    });
  }

  function storedRef(value) {
    const ref = value?.ref ?? value;
    if (
      !ref ||
      !["sourceId", "sessionId", "segmentId", "messageId", "revision"].every(
        (field) => id(ref[field]),
      )
    )
      throw new MemoryError("VALIDATION");
    return {
      sourceId: ref.sourceId,
      sessionId: ref.sessionId,
      segmentId: ref.segmentId,
      messageId: ref.messageId,
      revision: ref.revision,
    };
  }

  function observationFromRow(row) {
    return row ? parse(row) : null;
  }

  function saveEmotionObservation(value) {
    const ref = storedRef(value);
    if (
      !id(value.id) ||
      !id(value.analyzerVersion) ||
      !["active", "expired", "retracted"].includes(value.status) ||
      typeof value.expiresAt !== "string" ||
      !Number.isFinite(Date.parse(value.expiresAt)) ||
      typeof value.createdAt !== "string" ||
      !Number.isFinite(Date.parse(value.createdAt)) ||
      typeof value.signal !== "string" ||
      !["none", "distress", "positive"].includes(value.signal) ||
      !["none", "check_in", "celebrate"].includes(value.suggestedAction) ||
      !["low", "medium", "high", "unknown"].includes(
        value.intensity ?? "unknown",
      ) ||
      !["low", "medium", "high", "unknown"].includes(
        value.confidence ?? "unknown",
      ) ||
      !["self", "other", "quoted", "unknown"].includes(
        value.target ?? "unknown",
      )
    )
      throw new MemoryError("VALIDATION");
    if (!conversation(ref.sourceId, ref.sessionId) || !getMessage(ref))
      throw new MemoryError("CONFLICT");
    const data = {
      id: value.id,
      ref,
      signal: value.signal,
      intensity: value.intensity ?? "unknown",
      confidence: value.confidence ?? "unknown",
      target: value.target ?? "unknown",
      suggestedAction: value.suggestedAction,
      analyzerVersion: value.analyzerVersion,
      status: value.status,
      expiresAt: new Date(value.expiresAt).toISOString(),
      createdAt: new Date(value.createdAt).toISOString(),
    };
    statement(
      "INSERT OR IGNORE INTO emotion_observations(id,source_id,session_id,segment_id,message_id,revision,analyzer_version,status,expires_at,created_at,data) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      data.id,
      ref.sourceId,
      ref.sessionId,
      ref.segmentId,
      ref.messageId,
      ref.revision,
      data.analyzerVersion,
      data.status,
      data.expiresAt,
      data.createdAt,
      JSON.stringify(data),
    );
    return observationFromRow(
      statement("SELECT data FROM emotion_observations WHERE id=?").get(
        data.id,
      ),
    );
  }

  function listEmotionObservations({ status } = {}) {
    if (
      status !== undefined &&
      !["active", "expired", "retracted"].includes(status)
    )
      throw new MemoryError("VALIDATION");
    const rows = statement(
      `SELECT data FROM emotion_observations ${status ? "WHERE status=?" : ""} ORDER BY rowid DESC`,
    ).all(...(status ? [status] : []));
    return rows.map(observationFromRow);
  }

  function createCareIntent(value) {
    const ref = storedRef(value);
    if (
      !id(value.id) ||
      !id(value.observationId) ||
      !["queued", "processing", "dispatched", "cancelled", "failed"].includes(
        value.status,
      ) ||
      !id(value.reason) ||
      !Number.isFinite(value.createdAt ? Date.parse(value.createdAt) : NaN)
    )
      throw new MemoryError("VALIDATION");
    const observation = observationFromRow(
      statement("SELECT data FROM emotion_observations WHERE id=?").get(
        value.observationId,
      ),
    );
    if (
      !observation ||
      observation.status !== "active" ||
      JSON.stringify(observation.ref) !== JSON.stringify(ref)
    )
      throw new MemoryError("CONFLICT");
    const data = {
      id: value.id,
      observationId: value.observationId,
      ref,
      reason: value.reason,
      status: value.status,
      createdAt: new Date(value.createdAt).toISOString(),
      notBefore: Number.isFinite(value.notBefore) ? value.notBefore : 0,
    };
    statement(
      "INSERT OR IGNORE INTO care_intents(id,observation_id,source_id,session_id,segment_id,message_id,revision,status,not_before,created_at,data) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      data.id,
      data.observationId,
      ref.sourceId,
      ref.sessionId,
      ref.segmentId,
      ref.messageId,
      ref.revision,
      data.status,
      data.notBefore,
      data.createdAt,
      JSON.stringify(data),
    );
    return parse(
      statement("SELECT data FROM care_intents WHERE observation_id=?").get(
        data.observationId,
      ),
    );
  }

  function listCareIntents({ status } = {}) {
    if (
      status !== undefined &&
      !["queued", "processing", "dispatched", "cancelled", "failed"].includes(
        status,
      )
    )
      throw new MemoryError("VALIDATION");
    const rows = statement(
      `SELECT data FROM care_intents ${status ? "WHERE status=?" : ""} ORDER BY rowid DESC`,
    ).all(...(status ? [status] : []));
    return rows.map(parse);
  }

  function claimCareIntents({
    consumerId,
    now = Date.now(),
    leaseMs = 15000,
    limit = 1,
  } = {}) {
    if (
      !id(consumerId) ||
      !Number.isFinite(now) ||
      !Number.isInteger(leaseMs) ||
      leaseMs < 1 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new MemoryError("VALIDATION");
    return transaction(() => {
      const rows = statement(
        "SELECT id,data,attempt FROM care_intents WHERE ((status='queued' AND next_attempt_at<=? AND not_before<=?) OR (status='processing' AND lease_expires_at<=?)) ORDER BY rowid LIMIT ?",
      ).all(now, now, now, limit);
      return rows.map((row) => {
        const leaseId = randomUUID();
        const attempt = row.attempt + 1;
        const intent = parse(row);
        intent.status = "processing";
        statement(
          "UPDATE care_intents SET status='processing',consumer_id=?,lease_id=?,lease_expires_at=?,attempt=? WHERE id=?",
        ).run(consumerId, leaseId, now + leaseMs, attempt, row.id);
        statement("UPDATE care_intents SET data=? WHERE id=?").run(
          JSON.stringify(intent),
          row.id,
        );
        return { intent, leaseId, attempt, leaseExpiresAt: now + leaseMs };
      });
    });
  }

  function finishCareIntent({
    consumerId,
    intentId,
    leaseId,
    status = "dispatched",
    conversationId,
    now = Date.now(),
    retryAfterMs = 1000,
    maxAttempts = 3,
  } = {}) {
    if (
      !id(consumerId) ||
      !id(intentId) ||
      !id(leaseId) ||
      !["dispatched", "cancelled", "failed"].includes(status) ||
      !Number.isFinite(now) ||
      !Number.isInteger(retryAfterMs) ||
      retryAfterMs < 0 ||
      !Number.isInteger(maxAttempts) ||
      maxAttempts < 1
    )
      throw new MemoryError("VALIDATION");
    if (
      conversationId !== undefined &&
      (status !== "dispatched" || !id(conversationId))
    )
      throw new MemoryError("VALIDATION");
    return transaction(() => {
      const row = statement(
        "SELECT status,attempt,data FROM care_intents WHERE id=? AND consumer_id=? AND lease_id=?",
      ).get(intentId, consumerId, leaseId);
      if (!row || row.status !== "processing")
        throw new MemoryError("CONFLICT");
      const finalStatus =
        status === "failed" && row.attempt < maxAttempts ? "queued" : status;
      statement(
        "UPDATE care_intents SET status=?,consumer_id=NULL,lease_id=NULL,lease_expires_at=NULL,next_attempt_at=? WHERE id=?",
      ).run(
        finalStatus,
        finalStatus === "queued" ? now + retryAfterMs : 0,
        intentId,
      );
      const intent = parse(row);
      intent.status = finalStatus;
      if (finalStatus === "dispatched") {
        intent.dispatchedAt = new Date(now).toISOString();
        if (conversationId !== undefined)
          intent.conversationId = conversationId;
      }
      statement("UPDATE care_intents SET data=? WHERE id=?").run(
        JSON.stringify(intent),
        intentId,
      );
      return finalStatus;
    });
  }

  function provideCareFeedback({ intentId, feedback, expectedStatus } = {}) {
    if (
      !id(intentId) ||
      !["helpful", "not_now", "incorrect", "dismissed"].includes(feedback) ||
      (expectedStatus !== undefined &&
        !["queued", "processing", "dispatched", "cancelled", "failed"].includes(
          expectedStatus,
        ))
    )
      throw new MemoryError("VALIDATION");
    return transaction(() => {
      const row = statement(
        "SELECT id,observation_id,status,data FROM care_intents WHERE id=?",
      ).get(intentId);
      if (
        !row ||
        (expectedStatus !== undefined && row.status !== expectedStatus)
      )
        throw new MemoryError("CONFLICT");
      const intent = parse(row);
      const observation = observationFromRow(
        statement("SELECT data FROM emotion_observations WHERE id=?").get(
          row.observation_id,
        ),
      );
      if (!observation) throw new MemoryError("CONFLICT");
      if (intent.feedback !== undefined) {
        if (intent.feedback === feedback) return intent;
        throw new MemoryError("CONFLICT");
      }
      const feedbackAt = new Date().toISOString();
      intent.feedback = feedback;
      intent.feedbackAt = feedbackAt;
      const nextStatus = ["not_now", "incorrect", "dismissed"].includes(
        feedback,
      )
        ? "cancelled"
        : row.status;
      intent.status = nextStatus;
      statement(
        "UPDATE care_intents SET status=?,consumer_id=NULL,lease_id=NULL,lease_expires_at=NULL,data=? WHERE id=?",
      ).run(nextStatus, JSON.stringify(intent), intentId);
      if (feedback === "incorrect") {
        observation.status = "retracted";
        observation.updatedAt = feedbackAt;
        statement(
          "UPDATE emotion_observations SET status=?,data=? WHERE id=?",
        ).run("retracted", JSON.stringify(observation), observation.id);
      }
      return intent;
    });
  }

  function setCompanionSettings(value) {
    if (!companionSettingsValid(value, { partial: true, allowUnknown: false }))
      throw new MemoryError("VALIDATION");
    const previous = normalizeCompanionSettings(getCompanionSettings());
    const normalized = normalizeCompanionSettings({
      ...previous,
      ...value,
    });
    if (!previous.analysisEnabled && normalized.analysisEnabled) {
      statement(
        "INSERT INTO companion_meta(key,value) SELECT 'micho-analysis-watermark',CAST(coalesce(max(row_id),0) AS TEXT) FROM messages WHERE true ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      ).run();
    }
    statement(
      "INSERT INTO companion_meta(key,value) VALUES('settings',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).run(JSON.stringify(normalized));
    if (
      JSON.stringify(previous) !== JSON.stringify(normalized) &&
      getMichoSession()
    ) {
      const state = getMichoPersonality();
      state.revision++;
      writeMichoPersonality(state);
    }
    if (!normalized.analysisEnabled || !normalized.proactiveContactEnabled) {
      cancelMichoPlans();
      statement(
        "UPDATE micho_timeline SET data=json_set(data,'$.directDelivery.status','cancelled') WHERE json_extract(data,'$.directDelivery.status') IN ('pending','failed','sending')",
      ).run();
    }
    return structuredClone(normalized);
  }

  function getCompanionSettings() {
    const row = statement(
      "SELECT value FROM companion_meta WHERE key='settings'",
    ).get();
    return row ? JSON.parse(row.value) : null;
  }

  function normalizedMichoBinding(value) {
    if (
      !value ||
      typeof value !== "object" ||
      !id(value.conversationId) ||
      !id(value.profileId) ||
      !(value.backendId === null || id(value.backendId)) ||
      typeof value.updatedAt !== "string" ||
      !Number.isFinite(Date.parse(value.updatedAt))
    )
      throw new MemoryError("VALIDATION");
    return {
      conversationId: value.conversationId,
      profileId: value.profileId,
      backendId: value.backendId,
      updatedAt: new Date(value.updatedAt).toISOString(),
    };
  }

  function moveMichoBinding(existing, binding) {
    const oldKey = michoBindingKey(existing),
      newKey = michoBindingKey(binding);
    if (oldKey === newKey) return;
    if (
      statement("SELECT 1 FROM companion_meta WHERE key=?").get(
        `micho-state:${newKey}`,
      ) ||
      statement("SELECT 1 FROM micho_timeline WHERE binding_key=? LIMIT 1").get(
        newKey,
      )
    )
      throw new MemoryError("CONFLICT");
    const state =
      storedMichoPersonality(oldKey) ?? initialMichoPersonality(existing);
    statement(
      "UPDATE micho_timeline SET binding_key=?,data=json_set(data,'$.bindingKey',?) WHERE binding_key=?",
    ).run(newKey, newKey, oldKey);
    statement(
      "UPDATE companion_events SET data=json_set(data,'$.backendId',?) WHERE json_extract(data,'$.backendId') IS NULL AND id IN (SELECT json_extract(data,'$.companionEventId') FROM micho_timeline WHERE binding_key=?)",
    ).run(binding.backendId, newKey);
    state.bindingKey = newKey;
    state.revision++;
    writeMichoPersonality(state);
    statement("DELETE FROM companion_meta WHERE key=?").run(
      `micho-state:${oldKey}`,
    );
  }

  function setMichoSession(value) {
    const binding = normalizedMichoBinding(value);
    const existing = getMichoSession();
    if (
      existing &&
      (existing.conversationId !== binding.conversationId ||
        existing.profileId !== binding.profileId ||
        (existing.backendId !== null &&
          existing.backendId !== binding.backendId))
    )
      throw new MemoryError("CONFLICT");
    return transaction(() => {
      if (existing && michoBindingKey(existing) === michoBindingKey(binding))
        return structuredClone(existing);
      if (existing) moveMichoBinding(existing, binding);
      statement(
        "INSERT INTO companion_meta(key,value) VALUES('micho-session',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      ).run(JSON.stringify(binding));
      return structuredClone(binding);
    });
  }

  /** Explicit branch adoption: one relationship owner, no transcript rewriting. */
  function migrateMichoSession(input) {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).some((key) => !["from", "to"].includes(key))
    )
      throw new MemoryError("VALIDATION");
    const from = normalizedMichoBinding(input.from),
      to = normalizedMichoBinding(input.to);
    if (
      from.backendId !== to.backendId ||
      from.profileId !== to.profileId ||
      from.conversationId === to.conversationId
    )
      throw new MemoryError("CONFLICT");
    return transaction(() => {
      const existing = getMichoSession();
      if (existing && michoBindingKey(existing) === michoBindingKey(to))
        return existing;
      if (!existing || michoBindingKey(existing) !== michoBindingKey(from))
        throw new MemoryError("CONFLICT");
      moveMichoBinding(existing, to);
      statement(
        "UPDATE companion_meta SET value=? WHERE key='micho-session'",
      ).run(JSON.stringify(to));
      return structuredClone(to);
    });
  }

  function getMichoSession() {
    const row = statement(
      "SELECT value FROM companion_meta WHERE key='micho-session'",
    ).get();
    return row ? JSON.parse(row.value) : null;
  }

  function clearMichoSession(expectedConversationId, backendId) {
    if (!id(expectedConversationId) || !(backendId === null || id(backendId)))
      throw new MemoryError("VALIDATION");
    const existing = getMichoSession();
    if (
      existing &&
      (existing.conversationId !== expectedConversationId ||
        existing.backendId !== backendId)
    )
      throw new MemoryError("CONFLICT");
    statement("DELETE FROM companion_meta WHERE key='micho-session'").run();
  }

  function getMichoPersonality() {
    const binding = getMichoSession();
    return (
      storedMichoPersonality(michoBindingKey(binding)) ??
      initialMichoPersonality(binding)
    );
  }

  /** Migrate timing once; do not move the deadline on every timer tick. */
  function refreshMichoCooldown(now) {
    const state = getMichoPersonality();
    const settings = normalizeCompanionSettings(getCompanionSettings());
    if (
      !state.bindingKey ||
      !settings.analysisEnabled ||
      !settings.proactiveContactEnabled ||
      (state.cooldownPolicyVersion === 3 && !state.contactPaused)
    )
      return state;
    for (const field of ["nextEligibleAt", "reviewDeferredUntil"])
      if (Date.parse(state[field]) > now + MICHO_MAX_COOLDOWN_MS)
        state[field] = new Date(now + MICHO_MAX_COOLDOWN_MS).toISOString();
    if (state.activePlan) state.activePlan.dueAt = state.nextEligibleAt;
    state.contactPaused = false;
    state.cooldownPolicyVersion = 3;
    state.revision++;
    writeMichoPersonality(state);
    return state;
  }

  function reserveMichoAction({ eventKey, userRef, answerRef, now }) {
    return transaction(() => {
      const state = refreshMichoCooldown(now);
      const settings = normalizeCompanionSettings(getCompanionSettings());
      if (
        !state.bindingKey ||
        !settings.analysisEnabled ||
        !settings.proactiveContactEnabled ||
        !michoEvidenceAvailable({ userRef, answerRef }) ||
        !michoMessageIsNew(userRef)
      )
        throw new MemoryError("FORBIDDEN");
      if (state.pendingAction) {
        if (state.pendingAction.eventKey !== eventKey)
          throw new MemoryError("CONFLICT");
        return state.pendingAction;
      }
      if (Date.parse(state.nextEligibleAt) > now)
        throw new MemoryError("CONFLICT");
      state.pendingAction = {
        id: randomUUID(),
        eventKey,
        userRef: storedRef(userRef),
        answerRef: storedRef(answerRef),
        attempt: 0,
        retryAt: 0,
      };
      state.revision++;
      writeMichoPersonality(state);
      return structuredClone(state.pendingAction);
    });
  }

  function failMichoAction(actionId, now) {
    const state = getMichoPersonality();
    if (state.pendingAction?.id !== actionId) return;
    const attempt = Math.min((state.pendingAction.attempt ?? 0) + 1, 3);
    state.pendingAction.attempt = attempt;
    state.pendingAction.retryAt =
      now + (attempt >= 3 ? 5 * 60000 : 15000 * 2 ** (attempt - 1));
    state.nextEligibleAt = new Date(state.pendingAction.retryAt).toISOString();
    state.revision++;
    writeMichoPersonality(state);
  }

  function cancelMichoAction(actionId) {
    return transaction(() => {
      const state = getMichoPersonality();
      if (!state.pendingAction || state.pendingAction.id !== actionId) return;
      if (Date.parse(state.nextEligibleAt) === state.pendingAction.retryAt)
        state.nextEligibleAt = state.activePlan?.dueAt ?? null;
      state.pendingAction = null;
      state.revision++;
      writeMichoPersonality(state);
    });
  }

  /** Explicit user override, never a model assessment or permission change. */
  function setMichoCloseness(input) {
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).some(
        (key) => !["binding", "score", "expectedRevision"].includes(key),
      ) ||
      !Number.isFinite(input.score) ||
      input.score < 0 ||
      input.score > 100 ||
      !Number.isInteger(input.expectedRevision) ||
      input.expectedRevision < 0 ||
      !input.binding ||
      !id(input.binding.conversationId) ||
      !id(input.binding.profileId) ||
      !id(input.binding.backendId)
    )
      throw new MemoryError("VALIDATION");
    return transaction(() => {
      const state = getMichoPersonality();
      if (
        !state.bindingKey ||
        state.bindingKey !== michoBindingKey(input.binding) ||
        state.revision !== input.expectedRevision
      )
        throw new MemoryError("CONFLICT");
      const score = Math.round(input.score * 1000) / 1000;
      state.closeness = score;
      state.dimensions = Object.fromEntries(
        MICHO_RELATIONSHIP_DIMENSIONS.map((key) => [key, score]),
      );
      state.baselineDimensions = structuredClone(state.dimensions);
      // Earlier evidence remains auditable but must not be reapplied to the new
      // user-selected baseline during feedback, deletion or source retraction.
      state.scoreEpoch = (state.scoreEpoch ?? 0) + 1;
      state.manualCloseness = { score, setAt: new Date().toISOString() };
      state.revision++;
      writeMichoPersonality(state);
      return structuredClone(state);
    });
  }

  function storedMichoPersonality(bindingKey) {
    const row = statement("SELECT value FROM companion_meta WHERE key=?").get(
      `micho-state:${bindingKey}`,
    );
    if (!row) return null;
    const state = JSON.parse(row.value);
    if (state.baselineDimensions) return state;
    const assessed = statement(
      "SELECT 1 FROM micho_timeline WHERE binding_key=? AND json_extract(data,'$.kind')='relationship' LIMIT 1",
    ).get(bindingKey);
    if (assessed) {
      // The preceding producer initialized all dimensions at zero. Inferring a
      // baseline from sums is unsafe after retraction and clamping at 0/100.
      state.baselineDimensions = Object.fromEntries(
        MICHO_RELATIONSHIP_DIMENSIONS.map((dimension) => [dimension, 0]),
      );
    } else {
      const defaults = initialMichoPersonality(null);
      state.baselineDimensions = defaults.baselineDimensions;
      state.dimensions = defaults.dimensions;
      state.closeness = defaults.closeness;
    }
    state.revision++;
    writeMichoPersonality(state);
    return state;
  }

  function michoMessageIsNew(ref) {
    const watermark = Number(
      statement(
        "SELECT value FROM companion_meta WHERE key='micho-analysis-watermark'",
      ).get()?.value ?? 0,
    );
    return (
      (statement(
        "SELECT row_id FROM messages WHERE source_id=? AND session_id=? AND segment_id=? AND message_id=? AND revision=?",
      ).get(...key(ref), ref.revision)?.row_id ?? 0) > watermark
    );
  }

  function writeMichoPersonality(state) {
    statement(
      "INSERT INTO companion_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).run(`micho-state:${state.bindingKey}`, JSON.stringify(state));
  }

  function michoEvidenceAvailable(event) {
    return [event.userRef, event.answerRef].filter(Boolean).every((ref) => {
      const config = source(ref.sourceId);
      const metadata = conversation(ref.sourceId, ref.sessionId);
      return (
        permittedSession(config, ref.sessionId) &&
        getMessage(ref) &&
        metadata &&
        (metadata.scopeMapping === "personal"
          ? config.allowPersonal
          : metadata.scopeMapping === "project"
            ? config.allowedProjects.includes(metadata.projectId)
            : true)
      );
    });
  }

  function listMichoTimeline({ limit = 20, from } = {}) {
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      (from !== undefined && !Number.isFinite(Date.parse(from)))
    )
      throw new MemoryError("VALIDATION");
    return statement(
      `SELECT data FROM micho_timeline WHERE binding_key=? ${from ? "AND created_at>=?" : ""} ORDER BY created_at DESC,rowid DESC LIMIT ?`,
    )
      .all(
        michoBindingKey(getMichoSession()),
        ...(from ? [new Date(from).toISOString()] : []),
        limit,
      )
      .map(parse);
  }

  function getMichoDecision(eventKey) {
    return parse(
      statement(
        "SELECT data FROM micho_timeline WHERE binding_key=? AND event_key=?",
      ).get(michoBindingKey(getMichoSession()), eventKey),
    );
  }

  function cancelMichoPlans() {
    const state = getMichoPersonality();
    if (
      !state.bindingKey ||
      (!state.activePlan && !state.nextEligibleAt && !state.pendingAction)
    )
      return;
    state.activePlan = null;
    state.nextEligibleAt = null;
    state.pendingAction = null;
    state.revision++;
    writeMichoPersonality(state);
    statement(
      "UPDATE micho_timeline SET data=json_set(data,'$.planCancelled',json('true')) WHERE binding_key=?",
    ).run(state.bindingKey);
  }

  function rebuildMichoPersonality(bindingKey) {
    const binding = JSON.parse(bindingKey);
    const old = storedMichoPersonality(bindingKey);
    const next = initialMichoPersonality(
      {
        backendId: binding[0],
        profileId: binding[1],
        conversationId: binding[2],
      },
      old?.baselineDimensions,
    );
    next.scoreEpoch = old?.scoreEpoch ?? 0;
    next.careStartedAt = old?.careStartedAt ?? null;
    next.reviewDeferredUntil = old?.reviewDeferredUntil ?? null;
    if (old?.manualCloseness) next.manualCloseness = old.manualCloseness;
    for (const row of statement(
      "SELECT data FROM micho_timeline WHERE binding_key=? ORDER BY created_at,rowid",
    ).all(bindingKey)) {
      const event = parse(row);
      if (event.status === "retracted") continue;
      if (event.feedbackPlanningVersion >= 2 && event.planDeferredUntil) {
        next.reviewDeferredAt = [next.reviewDeferredAt, event.feedbackAt]
          .filter(Boolean)
          .sort()
          .at(-1);
        next.reviewDeferredUntil = [
          next.reviewDeferredUntil,
          event.planDeferredUntil,
        ]
          .filter(Boolean)
          .sort()
          .at(-1);
      }
      for (const dimension of MICHO_RELATIONSHIP_DIMENSIONS)
        if ((event.scoreEpoch ?? 0) === next.scoreEpoch)
          next.dimensions[dimension] = Math.max(
            0,
            Math.min(
              100,
              next.dimensions[dimension] +
                (event.dimensionChanges?.[dimension] ?? 0),
            ),
          );
      if (event.kind === "relationship")
        next.lastDirectInteractionAt = event.createdAt;
      if (event.kind === "care") next.careStartedAt ??= event.createdAt;
      if (!event.preservePlan) {
        const dueAt = event.planDeferredUntil ?? event.nextEligibleAt;
        next.nextEligibleAt = event.planCancelled ? null : dueAt;
        next.activePlan =
          event.scheduleCare && dueAt && !event.planCancelled
            ? {
                id: event.id,
                dueAt,
                userRef: event.userRef,
                answerRef: event.answerRef,
              }
            : null;
      }
      if (
        event.revisesCooldown &&
        Date.parse(event.createdAt) >=
          Date.parse(next.reviewDeferredAt ?? "1970-01-01")
      )
        next.reviewDeferredUntil = null;
      if (event.planningVersion >= 2 || event.feedbackPlanningVersion >= 2) {
        next.contactPaused = false;
        next.planningVersion = 2;
      } else if (
        event.contactPreference === "space" ||
        event.feedback === "not_now"
      )
        next.contactPaused = true;
      if (
        event.kind === "relationship" &&
        event.contactPreference === "welcome"
      )
        next.contactPaused = false;
      next.updatedAt = event.createdAt;
    }
    next.closeness =
      Math.round(
        (MICHO_RELATIONSHIP_DIMENSIONS.reduce(
          (sum, key) => sum + next.dimensions[key],
          0,
        ) /
          MICHO_RELATIONSHIP_DIMENSIONS.length) *
          1000,
      ) / 1000;
    if (
      !next.activePlan &&
      old?.activePlan?.origin === "recovery" &&
      michoEvidenceAvailable(old.activePlan)
    ) {
      next.activePlan = old.activePlan;
      next.nextEligibleAt = old.nextEligibleAt;
      next.contactPaused = false;
      next.planningVersion = 2;
    }
    if (
      next.activePlan &&
      Date.parse(next.reviewDeferredUntil) > Date.parse(next.nextEligibleAt)
    ) {
      next.nextEligibleAt = next.reviewDeferredUntil;
      next.activePlan.dueAt = next.reviewDeferredUntil;
    }
    if (
      next.contactPaused ||
      !normalizeCompanionSettings(getCompanionSettings()).analysisEnabled ||
      !normalizeCompanionSettings(getCompanionSettings())
        .proactiveContactEnabled
    )
      next.activePlan = null;
    next.revision = (old?.revision ?? 0) + 1;
    next.cooldownPolicyVersion = old?.cooldownPolicyVersion;
    next.pendingAction =
      old?.pendingAction &&
      michoEvidenceAvailable(old.pendingAction) &&
      normalizeCompanionSettings(getCompanionSettings()).analysisEnabled &&
      normalizeCompanionSettings(getCompanionSettings()).proactiveContactEnabled
        ? old.pendingAction
        : null;
    writeMichoPersonality(next);
  }

  function retractMichoEvidence(predicate) {
    const bindings = new Set();
    for (const row of statement(
      "SELECT data FROM micho_timeline WHERE status<>'retracted'",
    ).all()) {
      const event = parse(row);
      if (!predicate(event)) continue;
      storedMichoPersonality(event.bindingKey);
      event.status = "retracted";
      event.response = null;
      event.analysis = null;
      event.trigger = null;
      event.reason = "evidence_changed";
      event.nextEligibleAt = null;
      event.scheduleCare = false;
      statement(
        "UPDATE micho_timeline SET status='retracted',data=? WHERE id=?",
      ).run(JSON.stringify(event), event.id);
      if (event.companionEventId) {
        statement(
          "UPDATE companion_events SET status='retracted',data=json_set(data,'$.status','retracted','$.response',null,'$.analysis',null) WHERE id=?",
        ).run(event.companionEventId);
      }
      bindings.add(event.bindingKey);
    }
    for (const bindingKey of bindings) rebuildMichoPersonality(bindingKey);
  }

  /** Atomic single writer for relationship changes, plans, timeline and supplements. */
  function saveMichoDecision(value) {
    return transaction(() => {
      const state = getMichoPersonality();
      if (getMichoDecision(value.eventKey))
        return getMichoDecision(value.eventKey);
      if (
        value.bindingKey !== state.bindingKey ||
        value.expectedRevision !== state.revision
      )
        throw new MemoryError("CONFLICT");
      const userRef = storedRef(value.userRef);
      const answerRef = value.answerRef ? storedRef(value.answerRef) : null;
      const settings = normalizeCompanionSettings(getCompanionSettings());
      const planning =
        settings.analysisEnabled && settings.proactiveContactEnabled;
      state.careStartedAt ??= statement(
        "SELECT min(created_at) AS started FROM micho_timeline WHERE binding_key=? AND json_extract(data,'$.kind')='care'",
      ).get(state.bindingKey).started;
      if (
        !id(value.id) ||
        !id(value.eventKey) ||
        ![
          "relationship",
          "cooldown",
          "supplement",
          "care",
          "suppressed",
        ].includes(value.kind) ||
        !["generated", "suppressed"].includes(value.status) ||
        !Number.isFinite(Date.parse(value.createdAt)) ||
        typeof value.reason !== "string" ||
        value.reason.length > 500 ||
        (value.response !== null &&
          (typeof value.response !== "string" ||
            value.response.length > 2000)) ||
        (value.nextEligibleAt !== null &&
          (!Number.isFinite(Date.parse(value.nextEligibleAt)) ||
            Date.parse(value.nextEligibleAt) <= Date.parse(value.createdAt))) ||
        !michoEvidenceAvailable({ userRef, answerRef })
      )
        throw new MemoryError("VALIDATION");
      if (value.kind === "cooldown") {
        const user = getMessage(userRef),
          request = user && parseMichoCooldownRequest(user.text);
        if (
          !settings.analysisEnabled ||
          !request ||
          user.role !== "user" ||
          user.sessionId !== getMichoSession()?.conversationId ||
          user.ingestionMode !== "live" ||
          user.completion !== "complete" ||
          user.historyKind === "replay" ||
          !michoMessageIsNew(userRef) ||
          value.status !== "suppressed" ||
          value.response !== null ||
          value.analysis !== null ||
          value.relationshipChange ||
          request.minutes !== value.cooldownRequest?.minutes ||
          request.evidence !== value.cooldownRequest?.evidence
        )
          throw new MemoryError("VALIDATION");
      }
      if (
        value.relationshipChange &&
        MICHO_RELATIONSHIP_DIMENSIONS.some(
          (key) =>
            !Number.isFinite(value.relationshipChange[key]) ||
            Math.abs(value.relationshipChange[key]) > 5,
        )
      )
        throw new MemoryError("VALIDATION");
      const event = {
        id: value.id,
        eventKey: value.eventKey,
        bindingKey: state.bindingKey,
        userRef,
        answerRef,
        kind: value.kind,
        status: value.status,
        reason: value.reason,
        response: value.response,
        createdAt: value.createdAt,
        nextEligibleAt: planning
          ? michoNextReviewAt({
              suggested: value.nextEligibleAt,
              now: Date.parse(value.createdAt),
              previous: state.nextEligibleAt,
              space: value.contactPreference === "space" || state.contactPaused,
              shorten:
                value.revisesCooldown || value.contactPreference === "welcome",
            })
          : value.nextEligibleAt,
        scheduleCare: planning || value.scheduleCare === true,
        planningVersion: planning ? 3 : undefined,
        revisesCooldown: value.revisesCooldown === true,
        contactPreference: value.contactPreference,
        relationshipChange: value.relationshipChange ?? null,
        preservePlan: value.preservePlan === true,
        analysis: value.analysis,
        ...(value.kind === "cooldown"
          ? { cooldownRequest: { ...value.cooldownRequest, applied: planning } }
          : {}),
        trigger: value.trigger,
        scoreEpoch: state.scoreEpoch ?? 0,
      };
      if (event.revisesCooldown) {
        state.reviewDeferredUntil = null;
        state.reviewDeferredAt = null;
      }
      if (
        planning &&
        Date.parse(state.reviewDeferredUntil) > Date.parse(event.nextEligibleAt)
      )
        event.nextEligibleAt = new Date(
          Math.min(
            Date.parse(state.reviewDeferredUntil),
            Date.parse(event.createdAt) + MICHO_MAX_COOLDOWN_MS,
          ),
        ).toISOString();
      if (event.kind === "care" && event.status === "generated") {
        const selected = chooseDirectMessage();
        if (typeof selected !== "boolean") throw new MemoryError("VALIDATION");
        event.directDelivery = {
          status: selected ? "pending" : "skipped",
          destination: getMichoSession(),
          eventId: event.id,
          attempt: 0,
          nextAttemptAt: 0,
        };
      }
      const growth = (window) =>
        statement(
          "SELECT coalesce(sum(max(0,json_extract(data,'$.closenessChange'))),0) AS growth FROM micho_timeline WHERE binding_key=? AND status<>'retracted' AND created_at>? AND created_at<=?",
        ).get(
          state.bindingKey,
          new Date(Date.parse(event.createdAt) - window).toISOString(),
          event.createdAt,
        ).growth;
      const applied = applyMichoDecision(state, event, {
        hour: growth(3600000),
        day: growth(86400000),
      });
      event.dimensionChanges = applied.dimensionChanges;
      event.closenessChange = applied.closenessChange;
      if (event.preservePlan) {
        applied.state.nextEligibleAt = state.nextEligibleAt;
        applied.state.activePlan = state.activePlan;
      }
      if (planning) {
        applied.state.planningVersion = 3;
        applied.state.cooldownPolicyVersion = 3;
      }
      if (event.revisesCooldown) {
        applied.state.reviewDeferredUntil = null;
        applied.state.reviewDeferredAt = null;
        if (applied.state.pendingAction)
          applied.state.pendingAction.retryAt = Date.parse(
            event.nextEligibleAt,
          );
      }
      if (state.pendingAction?.eventKey === event.eventKey)
        applied.state.pendingAction = null;
      if (
        !normalizeCompanionSettings(getCompanionSettings())
          .proactiveContactEnabled
      )
        applied.state.activePlan = null;
      if (
        event.kind === "supplement" &&
        event.status === "generated" &&
        answerRef
      ) {
        const supplement = saveCompanionEvent({
          id: value.id,
          userRef,
          answerRef,
          sourceAgentMessageId: answerRef.messageId,
          backendId: getMichoSession().backendId,
          michoProfileId: getMichoSession().profileId,
          analysis: event.analysis,
          status: "generated",
          reason: event.reason,
          response: event.response,
          createdAt: event.createdAt,
          policyVersion: "personality-v1",
        });
        event.companionEventId = supplement.id;
      }
      statement(
        "INSERT INTO micho_timeline(id,binding_key,event_key,source_id,session_id,status,created_at,data) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        event.id,
        event.bindingKey,
        event.eventKey,
        userRef.sourceId,
        userRef.sessionId,
        event.status,
        event.createdAt,
        JSON.stringify(event),
      );
      writeMichoPersonality(applied.state);
      return event;
    });
  }

  function provideMichoFeedback(eventId, feedback) {
    if (!["helpful", "not_now", "incorrect", "dismissed"].includes(feedback))
      throw new MemoryError("VALIDATION");
    return transaction(() => {
      const event = parse(
        statement(
          "SELECT data FROM micho_timeline WHERE id=? AND binding_key=?",
        ).get(eventId, michoBindingKey(getMichoSession())),
      );
      if (
        !event ||
        event.status === "retracted" ||
        !michoEvidenceAvailable(event) ||
        (event.feedback && event.feedback !== feedback)
      )
        throw new MemoryError("CONFLICT");
      event.feedback = feedback;
      event.feedbackAt ??= new Date().toISOString();
      if (feedback !== "helpful") {
        event.status = "suppressed";
        if (
          event.directDelivery &&
          event.directDelivery.status !== "dispatched"
        )
          event.directDelivery.status = "cancelled";
        const settings = normalizeCompanionSettings(getCompanionSettings());
        if (settings.analysisEnabled && settings.proactiveContactEnabled) {
          event.planDeferredUntil = michoNextReviewAt({
            now: Date.parse(event.feedbackAt),
            previous: getMichoPersonality().nextEligibleAt,
            space: true,
          });
          event.feedbackPlanningVersion = 2;
          event.planCancelled = false;
          event.scheduleCare = true;
          event.preservePlan = false;
        } else {
          event.planCancelled = true;
          cancelMichoPlans();
        }
      }
      statement("UPDATE micho_timeline SET status=?,data=? WHERE id=?").run(
        event.status,
        JSON.stringify(event),
        eventId,
      );
      if (event.companionEventId)
        statement(
          "UPDATE companion_events SET status=?,data=json_set(data,'$.status',?,'$.feedback',?,'$.feedbackAt',?) WHERE id=?",
        ).run(
          event.status,
          event.status,
          feedback,
          event.feedbackAt,
          event.companionEventId,
        );
      rebuildMichoPersonality(event.bindingKey);
      return event;
    });
  }

  function writeMichoTimelineEvent(event) {
    statement("UPDATE micho_timeline SET data=? WHERE id=?").run(
      JSON.stringify(event),
      event.id,
    );
  }

  function michoDirectDeliveryAllowed(event) {
    const settings = normalizeCompanionSettings(getCompanionSettings());
    return (
      event.status === "generated" &&
      settings.analysisEnabled &&
      settings.proactiveContactEnabled &&
      michoBindingKey(event.directDelivery?.destination) ===
        michoBindingKey(getMichoSession()) &&
      michoEvidenceAvailable(event)
    );
  }

  function claimMichoDirectMessage({ now, leaseMs = 60000 }) {
    return transaction(() => {
      for (const row of statement(
        "SELECT data FROM micho_timeline WHERE json_extract(data,'$.directDelivery.status') IN ('pending','failed','sending') ORDER BY created_at,rowid",
      ).all()) {
        const event = parse(row),
          delivery = event.directDelivery;
        if (!michoDirectDeliveryAllowed(event)) {
          delivery.status = "cancelled";
          writeMichoTimelineEvent(event);
          continue;
        }
        if (
          delivery.nextAttemptAt > now ||
          (delivery.status === "sending" && delivery.leaseExpiresAt > now)
        )
          continue;
        delivery.status = "sending";
        delivery.leaseId = randomUUID();
        delivery.leaseExpiresAt = now + leaseMs;
        writeMichoTimelineEvent(event);
        return {
          id: event.id,
          eventId: delivery.eventId,
          leaseId: delivery.leaseId,
          destination: delivery.destination,
          text: event.response,
          userRef: event.userRef,
          answerRef: event.answerRef,
        };
      }
      return null;
    });
  }

  function checkMichoDirectMessage(job) {
    const event = parse(
      statement("SELECT data FROM micho_timeline WHERE id=?").get(job.id),
    );
    return (
      event &&
      event.directDelivery?.status === "sending" &&
      event.directDelivery?.leaseId === job.leaseId &&
      michoDirectDeliveryAllowed(event)
    );
  }

  function finishMichoDirectMessage({
    id: eventId,
    leaseId,
    status,
    now,
    code,
  }) {
    return transaction(() => {
      const event = parse(
        statement("SELECT data FROM micho_timeline WHERE id=?").get(eventId),
      );
      if (!event || event.directDelivery?.leaseId !== leaseId) return;
      const delivery = event.directDelivery;
      delivery.status = status;
      delivery.attempt++;
      delivery.lastErrorCode = code ?? null;
      delivery.nextAttemptAt =
        status === "failed"
          ? now + Math.min(60000 * delivery.attempt, MICHO_MAX_COOLDOWN_MS)
          : 0;
      if (status === "dispatched")
        delivery.dispatchedAt = new Date(now).toISOString();
      delete delivery.leaseId;
      delete delivery.leaseExpiresAt;
      writeMichoTimelineEvent(event);
    });
  }

  /** Companion records are projections, never messages in either agent's transcript. */
  function saveCompanionEvent(value) {
    const userRef = storedRef(value.userRef);
    const answerRef = storedRef(value.answerRef);
    if (
      !id(value.id) ||
      !["generated", "suppressed", "retracted"].includes(value.status) ||
      !id(value.reason) ||
      !Number.isFinite(Date.parse(value.createdAt)) ||
      !getMessage(userRef) ||
      !getMessage(answerRef) ||
      userRef.sourceId !== answerRef.sourceId ||
      userRef.sessionId !== answerRef.sessionId ||
      (value.response !== null &&
        (typeof value.response !== "string" || value.response.length > 2000))
    )
      throw new MemoryError("VALIDATION");
    statement(
      "INSERT OR IGNORE INTO companion_events(id,source_id,session_id,user_message_id,answer_message_id,status,created_at,data) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      value.id,
      answerRef.sourceId,
      answerRef.sessionId,
      userRef.messageId,
      answerRef.messageId,
      value.status,
      value.createdAt,
      JSON.stringify({ ...value, userRef, answerRef }),
    );
    return getCompanionEvent(answerRef);
  }

  function getCompanionEvent(ref) {
    return parse(
      statement(
        "SELECT data FROM companion_events WHERE source_id=? AND session_id=? AND answer_message_id=?",
      ).get(ref.sourceId, ref.sessionId, ref.messageId),
    );
  }

  function listCompanionEvents({
    sourceId,
    sessionId,
    limit = 100,
    from,
    to,
    query,
  } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw new MemoryError("VALIDATION");
    const clauses = [],
      args = [];
    for (const bound of [from, to])
      if (bound !== undefined && !Number.isFinite(Date.parse(bound)))
        throw new MemoryError("VALIDATION");
    for (const [column, value] of [
      ["source_id", sourceId],
      ["session_id", sessionId],
      ["created_at", from],
    ]) {
      if (value !== undefined) {
        clauses.push(`${column}${column === "created_at" ? ">=" : "="}?`);
        args.push(
          column === "created_at" ? new Date(value).toISOString() : value,
        );
      }
    }
    if (to !== undefined) {
      clauses.push("created_at<?");
      args.push(new Date(to).toISOString());
    }
    if (from && to && Date.parse(from) >= Date.parse(to))
      throw new MemoryError("VALIDATION");
    if (query !== undefined) {
      if (typeof query !== "string" || query.length > 1000)
        throw new MemoryError("VALIDATION");
      if (query) {
        clauses.push(
          "instr(lower(coalesce(json_extract(data,'$.response'),'')),lower(?))>0",
        );
        args.push(query);
      }
    }
    return statement(
      `SELECT data FROM companion_events ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""} ORDER BY created_at DESC,rowid DESC LIMIT ?`,
    )
      .all(...args, limit)
      .map(parse);
  }

  function listCompanionResponses(input) {
    return listCompanionEvents(input).filter(
      (event) =>
        event.status === "generated" &&
        event.response &&
        getMessage(event.userRef) &&
        getMessage(event.answerRef),
    );
  }

  function provideCompanionFeedback(eventId, feedback) {
    const timeline = parse(
      statement("SELECT data FROM micho_timeline WHERE id=?").get(eventId),
    );
    if (timeline) {
      provideMichoFeedback(eventId, feedback);
      return getCompanionEvent(timeline.answerRef);
    }
    if (!["helpful", "not_now", "incorrect", "dismissed"].includes(feedback))
      throw new MemoryError("VALIDATION");
    const event = parse(
      statement("SELECT data FROM companion_events WHERE id=?").get(eventId),
    );
    if (!event) throw new MemoryError("CONFLICT");
    if (event.feedback && event.feedback !== feedback)
      throw new MemoryError("CONFLICT");
    event.feedback = feedback;
    event.feedbackAt ??= new Date().toISOString();
    if (feedback !== "helpful") event.status = "suppressed";
    statement("UPDATE companion_events SET status=?,data=? WHERE id=?").run(
      event.status,
      JSON.stringify(event),
      eventId,
    );
    return event;
  }

  function registerCaptureLease(input) {
    const config = source(input?.sourceId);
    if (
      !id(input?.sessionId) ||
      !id(input.captureEpochId) ||
      !Number.isFinite(input.lastHeartbeatAt) ||
      input.expiresAt !== input.lastHeartbeatAt + 15000
    )
      throw new MemoryError("VALIDATION");
    if (!permittedSession(config, input.sessionId))
      throw new MemoryError("FORBIDDEN");
    if (removed(input.sourceId, input.sessionId))
      throw new MemoryError("FORBIDDEN");
    return transaction(() => {
      if (!conversation(input.sourceId, input.sessionId)) {
        const metadata = {
          sourceId: input.sourceId,
          sessionId: input.sessionId,
          title: "Unmapped capture session",
          projectId: null,
          scopeMapping: "unmapped",
          cwd: "",
          activeBranchId: null,
        };
        statement(
          "INSERT INTO conversations(source_id,session_id,data) VALUES(?,?,?)",
        ).run(input.sourceId, input.sessionId, JSON.stringify(metadata));
      }
      const data = {
        sourceId: input.sourceId,
        sessionId: input.sessionId,
        captureEpochId: input.captureEpochId,
        lastHeartbeatAt: input.lastHeartbeatAt,
        expiresAt: input.expiresAt,
      };
      const previous = parse(
        statement(
          "SELECT data FROM capture_leases WHERE source_id=? AND session_id=? AND epoch_id=?",
        ).get(input.sourceId, input.sessionId, input.captureEpochId),
      );
      if (previous && previous.expiresAt <= input.lastHeartbeatAt) {
        const report = {
          id: `lease-expired:${input.captureEpochId}:${previous.expiresAt}`,
          sourceId: input.sourceId,
          sessionId: input.sessionId,
          segmentId: null,
          captureEpochId: input.captureEpochId,
          status: "uncertain",
          reason: "lease_expired",
          occurredAt: new Date(previous.expiresAt).toISOString(),
          lostRefs: [],
          coverageRefs: [],
          coveredReportIds: [],
        };
        statement(
          "INSERT OR IGNORE INTO capture_reports(source_id,id,session_id,data) VALUES(?,?,?,?)",
        ).run(
          input.sourceId,
          report.id,
          input.sessionId,
          JSON.stringify(report),
        );
      }
      statement(
        "INSERT INTO capture_leases(source_id,session_id,epoch_id,data) VALUES(?,?,?,?) ON CONFLICT(source_id,session_id,epoch_id) DO UPDATE SET data=excluded.data",
      ).run(
        input.sourceId,
        input.sessionId,
        input.captureEpochId,
        JSON.stringify(data),
      );
      return data;
    });
  }

  const adminOnly = (access) => {
    if (access?.role !== "admin") throw new MemoryError("FORBIDDEN");
  };
  const memory = (id) =>
    parse(statement("SELECT data FROM memories WHERE id=?").get(id));
  const authority = { getSource: source, getConversation: conversation };
  const statuses = [
    "candidate",
    "confirmed",
    "rejected",
    "superseded",
    "invalidated",
  ];
  function checkScope(scope, access) {
    if (
      !scope ||
      !["personal", "project"].includes(scope.kind) ||
      (scope.kind === "project" && !id(scope.projectId))
    )
      throw new MemoryError("VALIDATION");
    if (
      Object.keys(scope).some(
        (field) =>
          !(
            scope.kind === "personal" ? ["kind"] : ["kind", "projectId"]
          ).includes(field),
      )
    )
      throw new MemoryError("VALIDATION");
    if (access?.role === "admin") return;
    if (
      access?.role !== "reader" ||
      (scope.kind === "personal"
        ? !access.allowPersonal
        : !access.allowedProjects.includes(scope.projectId))
    )
      throw new MemoryError("FORBIDDEN");
  }
  function checkEvidence(input, access) {
    for (const ref of input.sourceRefs) {
      const origin = authorizeConversation(
        authority,
        access,
        ref?.sourceId,
        ref?.sessionId,
      );
      if (
        origin.scopeMapping !== input.scope.kind ||
        (input.scope.kind === "project" &&
          origin.projectId !== input.scope.projectId)
      )
        throw new MemoryError("FORBIDDEN");
      if (!getMessage(ref)) throw new MemoryError("CONFLICT");
    }
  }
  function validateMemoryInput(input, access, manual = false) {
    checkScope(input?.scope, access);
    if (
      !["preference", "project_fact", "decision", "lesson"].includes(
        input?.category,
      ) ||
      typeof input.text !== "string" ||
      !input.text.trim() ||
      [...input.text].length > 2000
    )
      throw new MemoryError("VALIDATION");
    if (
      !manual &&
      (!Array.isArray(input.sourceRefs) ||
        !input.sourceRefs.length ||
        input.sourceRefs.length > 20)
    )
      throw new MemoryError("VALIDATION");
  }
  function saveMemory(value) {
    statement("UPDATE memories SET data=? WHERE id=?").run(
      JSON.stringify(value),
      value.id,
    );
    return value;
  }
  function newMemory(input, authorship, proposalKey = null) {
    const time = new Date().toISOString();
    const value = {
      id: randomUUID(),
      scope: structuredClone(input.scope),
      category: input.category,
      text: input.text,
      status: authorship === "user" ? "confirmed" : "candidate",
      revision: randomUUID(),
      sourceRefs:
        authorship === "user" ? [] : structuredClone(input.sourceRefs),
      createdAt: time,
      updatedAt: time,
      supersedesId: null,
      authorship,
    };
    statement("INSERT INTO memories(id,proposal_key,data) VALUES(?,?,?)").run(
      value.id,
      proposalKey,
      JSON.stringify(value),
    );
    return value;
  }
  function proposeMemory(input, access) {
    validateMemoryInput(input, access);
    checkEvidence(input, access);
    const refs = [
      ...new Set(
        input.sourceRefs.map((ref) =>
          JSON.stringify({
            sourceId: ref.sourceId,
            sessionId: ref.sessionId,
            segmentId: ref.segmentId,
            messageId: ref.messageId,
            revision: ref.revision,
          }),
        ),
      ),
    ]
      .sort()
      .map((ref) => JSON.parse(ref));
    const normalized = {
      scope:
        input.scope.kind === "personal"
          ? { kind: "personal" }
          : { kind: "project", projectId: input.scope.projectId },
      category: input.category,
      text: input.text,
      sourceRefs: refs,
    };
    const secret = statement(
      "SELECT value FROM memory_meta WHERE key='proposal-secret'",
    ).get().value;
    const identity = createHmac("sha256", secret)
      .update(JSON.stringify(normalized))
      .digest("hex");
    if (
      statement("SELECT 1 FROM proposal_tombstones WHERE identity=?").get(
        identity,
      )
    )
      throw new MemoryError("CONFLICT");
    const existing = parse(
      statement("SELECT data FROM memories WHERE proposal_key=?").get(identity),
    );
    return existing ?? newMemory(normalized, "agent", identity);
  }
  function createManualMemory(input, access) {
    adminOnly(access);
    validateMemoryInput(input, access, true);
    return newMemory(input, "user");
  }
  function changeMemory(memoryId, input, access) {
    adminOnly(access);
    if (
      !id(memoryId) ||
      !id(input?.expectedRevision) ||
      !["confirm", "edit", "reject", "supersede"].includes(input.action)
    )
      throw new MemoryError("VALIDATION");
    return transaction(() => {
      const existing = memory(memoryId);
      if (!existing || existing.revision !== input.expectedRevision)
        throw new MemoryError("CONFLICT");
      if (["rejected", "invalidated", "superseded"].includes(existing.status))
        throw new MemoryError("CONFLICT");
      if (input.action === "confirm" || input.action === "supersede")
        checkEvidence(existing, access);
      if (input.action === "edit") {
        validateMemoryInput(
          { ...existing, text: input.text },
          access,
          existing.authorship === "user",
        );
        existing.text = input.text;
      }
      if (input.action === "reject") {
        existing.status = "rejected";
        const row = statement(
          "SELECT proposal_key FROM memories WHERE id=?",
        ).get(memoryId);
        if (row.proposal_key)
          statement(
            "INSERT OR IGNORE INTO proposal_tombstones(identity) VALUES(?)",
          ).run(row.proposal_key);
      }
      if (input.action === "confirm" || input.action === "supersede")
        existing.status = "confirmed";
      if (input.action === "supersede") {
        const previous = memory(input.supersedesId);
        if (
          !previous ||
          previous.id === memoryId ||
          previous.status !== "confirmed" ||
          JSON.stringify(previous.scope) !== JSON.stringify(existing.scope)
        )
          throw new MemoryError("CONFLICT");
        previous.status = "superseded";
        previous.revision = randomUUID();
        previous.updatedAt = new Date().toISOString();
        saveMemory(previous);
        existing.supersedesId = previous.id;
      }
      existing.revision = randomUUID();
      existing.updatedAt = new Date().toISOString();
      return saveMemory(existing);
    });
  }
  function eraseMemory(row) {
    if (row.proposal_key)
      statement(
        "INSERT OR IGNORE INTO proposal_tombstones(identity) VALUES(?)",
      ).run(row.proposal_key);
    statement("DELETE FROM memories WHERE id=?").run(row.id);
  }
  function forgetMemory(memoryId, expectedRevision, access) {
    adminOnly(access);
    transaction(() => {
      const row = statement(
        "SELECT id,proposal_key,data FROM memories WHERE id=?",
      ).get(memoryId);
      if (!row || parse(row).revision !== expectedRevision)
        throw new MemoryError("CONFLICT");
      eraseMemory(row);
    });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }
  function invalidateEvidence(ref) {
    for (const row of statement("SELECT data FROM memories").all()) {
      const value = parse(row);
      if (
        ["candidate", "confirmed"].includes(value.status) &&
        value.sourceRefs.some(
          (old) =>
            key(old).every((item, i) => item === key(ref)[i]) &&
            old.revision !== ref.revision,
        )
      ) {
        value.status = "invalidated";
        value.revision = randomUUID();
        value.updatedAt = new Date().toISOString();
        saveMemory(value);
      }
    }
  }

  function invalidateEmotionEvidence(ref) {
    const refs = storedRef(ref);
    for (const row of statement(
      "SELECT id,data FROM emotion_observations WHERE source_id=? AND session_id=? AND segment_id=? AND message_id=? AND revision<>? AND status='active'",
    ).all(
      refs.sourceId,
      refs.sessionId,
      refs.segmentId,
      refs.messageId,
      refs.revision,
    )) {
      const observation = parse(row);
      observation.status = "retracted";
      observation.updatedAt = new Date().toISOString();
      statement(
        "UPDATE emotion_observations SET status=?,data=? WHERE id=?",
      ).run("retracted", JSON.stringify(observation), row.id);
      statement(
        "UPDATE care_intents SET status='cancelled',consumer_id=NULL,lease_id=NULL,lease_expires_at=NULL WHERE observation_id=? AND status IN ('queued','processing')",
      ).run(observation.id);
      for (const intentRow of statement(
        "SELECT id,data FROM care_intents WHERE observation_id=? AND status='cancelled'",
      ).all(observation.id)) {
        const intent = parse(intentRow);
        intent.status = "cancelled";
        statement("UPDATE care_intents SET data=? WHERE id=?").run(
          JSON.stringify(intent),
          intentRow.id,
        );
      }
    }
  }
  function listMemories(scope, status, access) {
    adminOnly(access);
    checkScope(scope, access);
    if (!statuses.includes(status)) throw new MemoryError("VALIDATION");
    return statement("SELECT data FROM memories ORDER BY rowid DESC")
      .all()
      .map(parse)
      .filter(
        (value) =>
          value.status === status &&
          value.scope.kind === scope.kind &&
          (scope.kind === "personal" ||
            value.scope.projectId === scope.projectId),
      );
  }
  function searchMemory(scope, query, access) {
    checkScope(scope, access);
    if (typeof query !== "string" || [...query].length > 1000)
      throw new MemoryError("VALIDATION");
    const results = [];
    for (const row of statement(
      "SELECT data FROM memories ORDER BY rowid DESC",
    ).all()) {
      const value = parse(row);
      if (
        value.status !== "confirmed" ||
        value.scope.kind !== scope.kind ||
        (scope.kind === "project" &&
          value.scope.projectId !== scope.projectId) ||
        !value.text.toLowerCase().includes(query.toLowerCase())
      )
        continue;
      try {
        checkEvidence(value, access);
      } catch (error) {
        if (error instanceof MemoryError) continue;
        throw error;
      }
      if ([...JSON.stringify([...results, value])].length > 12000) break;
      results.push(value);
      if (results.length === 10) break;
    }
    return results;
  }

  function listConversationFilters(access) {
    if (access?.role !== "admin") throw new MemoryError("FORBIDDEN");
    const agents = new Map();
    const sessions = [];
    const projects = new Set();
    for (const row of statement(
      "SELECT source_id,session_id,data FROM conversations ORDER BY rowid DESC",
    ).all()) {
      const conversation = parse(row);
      const sourceConfig = source(row.source_id);
      const identity =
        conversation.agentIdentity ?? sourceConfig?.agentIdentity;
      if (identity?.id && identity.name)
        agents.set(identity.id, { id: identity.id, name: identity.name });
      if (conversation.projectId) projects.add(conversation.projectId);
      sessions.push({
        sourceId: row.source_id,
        id: row.session_id,
        title: conversation.title,
        agentId: identity?.id ?? "",
        projectId: conversation.projectId,
      });
    }
    return {
      agents: [...agents.values()].sort((a, b) => a.name.localeCompare(b.name)),
      sessions,
      projects: [...projects].sort(),
    };
  }

  return Object.freeze({
    setSource,
    ingest,
    getMessage,
    findMessages,
    forgetConversation,
    listMessageChanges,
    claimMessageChanges,
    finishMessageChange,
    saveEmotionObservation,
    listEmotionObservations,
    createCareIntent,
    listCareIntents,
    claimCareIntents,
    finishCareIntent,
    provideCareFeedback,
    setCompanionSettings,
    getCompanionSettings,
    setMichoSession,
    migrateMichoSession,
    getMichoSession,
    clearMichoSession,
    saveCompanionEvent,
    getCompanionEvent,
    listCompanionEvents,
    listCompanionResponses,
    provideCompanionFeedback,
    getMichoPersonality,
    refreshMichoCooldown,
    reserveMichoAction,
    failMichoAction,
    cancelMichoAction,
    claimMichoDirectMessage,
    checkMichoDirectMessage,
    finishMichoDirectMessage,
    setMichoCloseness,
    michoMessageIsNew,
    listMichoTimeline,
    getMichoDecision,
    saveMichoDecision,
    provideMichoFeedback,
    registerCaptureLease,
    proposeMemory,
    createManualMemory,
    changeMemory,
    forgetMemory,
    listMemories,
    searchMemory,
    listConversationFilters,
    getSource: source,
    listSources() {
      return statement("SELECT data FROM sources ORDER BY id").all().map(parse);
    },
    getConversation: conversation,
    getCursor(sourceId, streamId) {
      return (
        statement(
          "SELECT cursor FROM cursors WHERE source_id=? AND stream_id=?",
        ).get(sourceId, streamId)?.cursor ?? null
      );
    },
    getCaptureReports(sourceId) {
      return statement(
        "SELECT data FROM capture_reports WHERE source_id=? ORDER BY rowid",
      )
        .all(sourceId)
        .map(parse);
    },
    getCaptureLeases(sourceId) {
      return statement(
        "SELECT data FROM capture_leases WHERE source_id=? ORDER BY rowid",
      )
        .all(sourceId)
        .map(parse);
    },
    close() {
      if (!closed) {
        db.close();
        closed = true;
      }
    },
  });
}
