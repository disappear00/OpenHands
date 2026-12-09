import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID, randomBytes, createHmac } from "node:crypto";
import { MemoryError } from "./client.mjs";
import { authorizeConversation } from "./search.mjs";

const id = (value) => typeof value === "string" && value.length > 0;
const parse = (row) => row ? JSON.parse(row.data) : null;
const key = (ref) => [ref.sourceId, ref.sessionId, ref.segmentId, ref.messageId];

const LEASE_SCHEMA = `CREATE TABLE capture_leases (
  source_id TEXT NOT NULL, session_id TEXT NOT NULL, epoch_id TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(source_id,session_id,epoch_id), FOREIGN KEY(source_id) REFERENCES sources(id)
);`;
const MEMORY_SCHEMA = `
CREATE TABLE memory_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE memories (id TEXT PRIMARY KEY,proposal_key TEXT UNIQUE,data TEXT NOT NULL);
CREATE TABLE proposal_tombstones (identity TEXT PRIMARY KEY);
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
PRAGMA user_version=3;
`;

/** One connection owns the store and holds an exclusive instance lease. */
export function openMemoryStore({ databasePath }) {
  if (!id(databasePath)) throw new MemoryError("VALIDATION");
  if (databasePath !== ":memory:") mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  let db;
  try {
    db = new DatabaseSync(databasePath, { timeout: 100 });
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (version > 3) throw new MemoryError("UNSUPPORTED_SOURCE");
    db.exec("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA journal_mode=WAL; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;");
    if (version === 0) db.exec(SCHEMA);
    if (version === 1 || version === 2) {
      db.exec("COMMIT");
      db.prepare("VACUUM INTO ?").run(`${databasePath}.schema-v${version}.${randomUUID()}.sqlite`);
      db.exec("BEGIN EXCLUSIVE");
      if (version === 1) db.exec(LEASE_SCHEMA);
      db.exec(`${MEMORY_SCHEMA} PRAGMA user_version=3;`);
    }
    db.exec("COMMIT");
    db.prepare("INSERT OR IGNORE INTO memory_meta(key,value) VALUES('proposal-secret',?)").run(randomBytes(32).toString("hex"));
  } catch (error) {
    try { db?.exec("ROLLBACK"); } catch { /* No active transaction. */ }
    db?.close();
    if (error instanceof MemoryError) throw error;
    if (error?.errcode === 5 || error?.errcode === 6 || String(error?.message).includes("locked")) throw new MemoryError("CONFLICT");
    throw new MemoryError("UNAVAILABLE");
  }
  let closed = false;
  const statement = (sql) => {
    if (closed) throw new MemoryError("UNAVAILABLE");
    return db.prepare(sql);
  };
  const removed = (sourceId, sessionId) => Boolean(statement("SELECT 1 FROM tombstones WHERE source_id=? AND session_id=?").get(sourceId, sessionId));
  const source = (sourceId) => parse(statement("SELECT data FROM sources WHERE id=?").get(sourceId));
  const conversation = (sourceId, sessionId) => parse(statement("SELECT data FROM conversations WHERE source_id=? AND session_id=?").get(sourceId, sessionId));
  const permittedSession = (config, sessionId) => config?.enabled && (config.approvedSessions?.mode === "all" || (config.approvedSessions?.mode === "selected" && config.approvedSessions.sessionIds.includes(sessionId)));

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
    if (value?.sourceId !== sourceId || !id(value.sessionId)) throw new MemoryError("VALIDATION");
    if (!permittedSession(config, value.sessionId)) throw new MemoryError("FORBIDDEN");
  }

  function setSource(config) {
    if (!id(config?.id) || !id(config.connectionId) || !["all", "selected"].includes(config.approvedSessions?.mode)) throw new MemoryError("VALIDATION");
    if (config.approvedSessions.mode === "selected" && (!Array.isArray(config.approvedSessions.sessionIds) || !config.approvedSessions.sessionIds.every(id))) throw new MemoryError("VALIDATION");
    const current = source(config.id);
    const sameConnection = statement("SELECT id FROM sources WHERE connection_id=?").get(config.connectionId);
    if ((current && current.connectionId !== config.connectionId) || (sameConnection && sameConnection.id !== config.id)) throw new MemoryError("CONFLICT");
    statement("INSERT INTO sources(id,connection_id,data) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").run(config.id, config.connectionId, JSON.stringify(config));
    return source(config.id);
  }

  function ingest(sourceId, input) {
    const config = source(sourceId);
    if (!config?.enabled) throw new MemoryError("FORBIDDEN");
    if (!id(input?.streamId) || !(input.nextCursor === null || typeof input.nextCursor === "string") || !["conversations", "segments", "messages", "captureReports"].every((field) => Array.isArray(input[field])) || input.messages.length > 100) throw new MemoryError("VALIDATION");
    return transaction(() => {
      const result = { inserted: 0, updated: 0, skipped: 0, acceptedCursor: input.nextCursor };
      for (const item of input.conversations) {
        verifyOrigin(config, sourceId, item);
        if (removed(sourceId, item.sessionId)) continue;
        if (!["personal", "project", "unmapped"].includes(item.scopeMapping) || typeof item.title !== "string" || typeof item.cwd !== "string") throw new MemoryError("VALIDATION");
        if (item.scopeMapping === "project" && !id(item.projectId)) throw new MemoryError("VALIDATION");
        statement("INSERT INTO conversations(source_id,session_id,data) VALUES(?,?,?) ON CONFLICT(source_id,session_id) DO UPDATE SET data=excluded.data").run(sourceId, item.sessionId, JSON.stringify(item));
      }
      for (const item of input.segments) {
        verifyOrigin(config, sourceId, item);
        if (removed(sourceId, item.sessionId)) continue;
        if (!id(item.id) || !id(item.captureEpochId) || !["live", "replay"].includes(item.kind) || typeof item.archived !== "boolean" || !conversation(sourceId, item.sessionId)) throw new MemoryError("VALIDATION");
        const current = statement("SELECT data FROM segments WHERE source_id=? AND session_id=? AND id=?").get(sourceId, item.sessionId, item.id);
        if (current && (parse(current).captureEpochId !== item.captureEpochId || parse(current).kind !== item.kind || parse(current).archived !== item.archived)) throw new MemoryError("CONFLICT");
        const epoch = statement("SELECT id FROM segments WHERE source_id=? AND session_id=? AND epoch_id=?").get(sourceId, item.sessionId, item.captureEpochId);
        if (epoch && epoch.id !== item.id) throw new MemoryError("CONFLICT");
        statement("INSERT OR IGNORE INTO segments(source_id,session_id,id,epoch_id,archived,data) VALUES(?,?,?,?,?,?)").run(sourceId, item.sessionId, item.id, item.captureEpochId, Number(item.archived), JSON.stringify(item));
      }
      for (const raw of input.messages) {
        verifyOrigin(config, sourceId, raw);
        if (removed(sourceId, raw.sessionId)) { result.skipped++; continue; }
        if (!["segmentId", "messageId", "revision"].every((field) => id(raw[field])) || typeof raw.text !== "string" || !["user", "assistant"].includes(raw.role) || !id(raw.capturedAt)) throw new MemoryError("VALIDATION");
        if (!statement("SELECT 1 FROM segments WHERE source_id=? AND session_id=? AND id=?").get(sourceId, raw.sessionId, raw.segmentId)) throw new MemoryError("VALIDATION");
        const item = {};
        for (const field of ["sourceId", "sessionId", "segmentId", "messageId", "revision", "role", "text", "sourceTime", "capturedAt", "identityKind", "parentMessageId", "branchId", "historyKind"]) item[field] = raw[field];
        item.capturedAt = new Date(raw.capturedAt).toISOString();
        item.sourceTime = raw.sourceTime === null ? null : new Date(raw.sourceTime).toISOString();
        const ids = key(item);
        const current = statement("SELECT row_id,revision,text,data FROM messages WHERE source_id=? AND session_id=? AND segment_id=? AND message_id=?").get(...ids);
        const seen = statement("SELECT 1 FROM revisions WHERE source_id=? AND session_id=? AND segment_id=? AND message_id=? AND revision=?").get(...ids, item.revision);
        if (seen) {
          if (current?.revision === item.revision && current.text !== item.text) throw new MemoryError("CONFLICT");
          result.skipped++;
          continue;
        }
        let rowId;
        if (current) {
          invalidateEvidence(item);
          rowId = current.row_id;
          statement("UPDATE messages SET revision=?,text=?,data=? WHERE row_id=?").run(item.revision, item.text, JSON.stringify(item), rowId);
          statement("DELETE FROM messages_fts WHERE rowid=?").run(rowId);
          result.updated++;
        } else {
          rowId = statement("INSERT INTO messages(source_id,session_id,segment_id,message_id,revision,text,data) VALUES(?,?,?,?,?,?,?)").run(...ids, item.revision, item.text, JSON.stringify(item)).lastInsertRowid;
          result.inserted++;
        }
        statement("INSERT INTO messages_fts(rowid,text) VALUES(?,?)").run(rowId, item.text);
        statement("INSERT INTO revisions(source_id,session_id,segment_id,message_id,revision) VALUES(?,?,?,?,?)").run(...ids, item.revision);
      }
      for (const report of input.captureReports) {
        verifyOrigin(config, sourceId, report);
        if (removed(sourceId, report.sessionId)) continue;
        if (!id(report.id) || !conversation(sourceId, report.sessionId) || !["gap", "uncertain", "complete"].includes(report.status) || !["buffer_overflow", "relay_exit", "journal_overflow", "lease_expired", "verified_backfill"].includes(report.reason)) throw new MemoryError("VALIDATION");
        const normalized = {};
        for (const field of ["id", "sourceId", "sessionId", "segmentId", "captureEpochId", "status", "reason", "occurredAt", "coveredReportIds"]) normalized[field] = report[field];
        for (const field of ["lostRefs", "coverageRefs"]) {
          if (!Array.isArray(report[field])) throw new MemoryError("VALIDATION");
          normalized[field] = report[field].map((ref) => {
            if (ref.sourceId !== sourceId || ref.sessionId !== report.sessionId || ![...key(ref), ref.revision].every(id)) throw new MemoryError("FORBIDDEN");
            return { sourceId: ref.sourceId, sessionId: ref.sessionId, segmentId: ref.segmentId, messageId: ref.messageId, revision: ref.revision };
          });
        }
        if (!Array.isArray(normalized.coveredReportIds) || !normalized.coveredReportIds.every(id)) throw new MemoryError("VALIDATION");
        const existing = parse(statement("SELECT data FROM capture_reports WHERE source_id=? AND id=?").get(sourceId, report.id));
        if (existing) {
          if (JSON.stringify(existing) !== JSON.stringify(normalized)) throw new MemoryError("CONFLICT");
          continue;
        }
        if (report.status === "complete") {
          if (!report.coveredReportIds.length) throw new MemoryError("CONFLICT");
          const covered = new Set(normalized.coverageRefs.map((ref) => JSON.stringify(ref)));
          for (const reportId of report.coveredReportIds) {
            const lost = parse(statement("SELECT data FROM capture_reports WHERE source_id=? AND id=?").get(sourceId, reportId));
            if (!lost || lost.status === "complete" || !lost.lostRefs?.length || lost.sessionId !== report.sessionId || !lost.lostRefs.every((ref) => covered.has(JSON.stringify(ref)) && getMessage(ref))) throw new MemoryError("CONFLICT");
          }
        }
        statement("INSERT INTO capture_reports(source_id,id,session_id,data) VALUES(?,?,?,?)").run(sourceId, report.id, report.sessionId, JSON.stringify(normalized));
      }
      statement("INSERT INTO cursors(source_id,stream_id,cursor) VALUES(?,?,?) ON CONFLICT(source_id,stream_id) DO UPDATE SET cursor=excluded.cursor").run(sourceId, input.streamId, input.nextCursor);
      return result;
    });
  }

  function getMessage(ref) {
    if (!ref || !key(ref).every(id) || !id(ref.revision)) throw new MemoryError("VALIDATION");
    return parse(statement("SELECT data FROM messages WHERE source_id=? AND session_id=? AND segment_id=? AND message_id=? AND revision=?").get(...key(ref), ref.revision));
  }

  function findMessages({ query = "", sourceId, sessionId, segmentId, messageId, projectId, agentIdentityId, agentName, includeArchivedSegments = false, includeArchivedBranches = false, limit = 100, grants, from, to, after, sort = "recent" } = {}) {
    if (typeof query !== "string" || !Number.isInteger(limit) || limit < 1 || limit > 1000) throw new MemoryError("VALIDATION");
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
    for (const [column, value] of [["source_id", sourceId], ["session_id", sessionId], ["segment_id", segmentId], ["message_id", messageId]]) {
      if (value !== undefined) { clauses.push(`m.${column}=?`); args.push(value); }
    }
    if (projectId !== undefined) { clauses.push("json_extract(c.data,'$.projectId')=?"); args.push(projectId); }
    if (agentIdentityId !== undefined) { clauses.push("coalesce(json_extract(c.data,'$.agentIdentity.id'),json_extract(origin.data,'$.agentIdentity.id'))=?"); args.push(agentIdentityId); }
    if (agentName !== undefined) { clauses.push("coalesce(json_extract(c.data,'$.agentIdentity.name'),json_extract(origin.data,'$.agentIdentity.name'))=?"); args.push(agentName); }
    const time = "coalesce(json_extract(m.data,'$.sourceTime'),json_extract(m.data,'$.capturedAt'))";
    if (from) { clauses.push(`${time}>=?`); args.push(from); }
    if (to) { clauses.push(`${time}<?`); args.push(to); }
    if (grants) {
      const choices = [];
      for (const grant of grants) {
        const parts = ["m.source_id=?"];
        const values = [grant.sourceId];
        if (grant.sessions.mode === "selected") {
          if (!grant.sessions.sessionIds.length) continue;
          parts.push(`m.session_id IN (${grant.sessions.sessionIds.map(() => "?").join(",")})`);
          values.push(...grant.sessions.sessionIds);
        }
        const scopes = [];
        if (grant.allowPersonal) scopes.push("json_extract(c.data,'$.scopeMapping')='personal'");
        if (grant.allowUnmapped) scopes.push("json_extract(c.data,'$.scopeMapping')='unmapped'");
        if (grant.projects.length) {
          scopes.push(`(json_extract(c.data,'$.scopeMapping')='project' AND json_extract(c.data,'$.projectId') IN (${grant.projects.map(() => "?").join(",")}))`);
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
    if (!includeArchivedBranches) clauses.push("(json_extract(c.data,'$.activeBranchId') IS NULL OR json_extract(m.data,'$.branchId')=json_extract(c.data,'$.activeBranchId'))");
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
    const order = relevant ? `${rank} ASC,m.row_id DESC` : `${time} DESC,m.row_id DESC`;
    return statement(`SELECT m.data,m.row_id,${time} AS effective_time,${rank} AS score,s.archived FROM messages m JOIN segments s ON s.source_id=m.source_id AND s.session_id=m.session_id AND s.id=m.segment_id JOIN conversations c ON c.source_id=m.source_id AND c.session_id=m.session_id JOIN sources origin ON origin.id=m.source_id ${ftsJoin} ${where} ORDER BY ${order} LIMIT ?`).all(...args, limit).map((row) => ({ ...parse(row), rowId: row.row_id, effectiveTime: row.effective_time, score: row.score, archived: Boolean(row.archived) }));
  }

  function forgetConversation(sourceId, sessionId) {
    if (!id(sourceId) || !id(sessionId)) throw new MemoryError("VALIDATION");
    transaction(() => {
      for (const row of statement("SELECT id,proposal_key,data FROM memories").all()) {
        if (parse(row).sourceRefs.some((ref) => ref.sourceId === sourceId && ref.sessionId === sessionId)) eraseMemory(row);
      }
      const rows = statement("SELECT row_id FROM messages WHERE source_id=? AND session_id=?").all(sourceId, sessionId);
      for (const row of rows) statement("DELETE FROM messages_fts WHERE rowid=?").run(row.row_id);
      statement("DELETE FROM conversations WHERE source_id=? AND session_id=?").run(sourceId, sessionId);
      statement("DELETE FROM capture_leases WHERE source_id=? AND session_id=?").run(sourceId, sessionId);
      statement("INSERT OR IGNORE INTO tombstones(source_id,session_id,created_at) VALUES(?,?,?)").run(sourceId, sessionId, new Date().toISOString());
    });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  function registerCaptureLease(input) {
    const config = source(input?.sourceId);
    if (!id(input?.sessionId) || !id(input.captureEpochId) || !Number.isFinite(input.lastHeartbeatAt) || input.expiresAt !== input.lastHeartbeatAt + 15000) throw new MemoryError("VALIDATION");
    if (!permittedSession(config, input.sessionId)) throw new MemoryError("FORBIDDEN");
    if (removed(input.sourceId, input.sessionId)) throw new MemoryError("FORBIDDEN");
    return transaction(() => {
      if (!conversation(input.sourceId, input.sessionId)) {
        const metadata = { sourceId: input.sourceId, sessionId: input.sessionId, title: "Unmapped capture session", projectId: null, scopeMapping: "unmapped", cwd: "", activeBranchId: null };
        statement("INSERT INTO conversations(source_id,session_id,data) VALUES(?,?,?)").run(input.sourceId, input.sessionId, JSON.stringify(metadata));
      }
      const data = { sourceId: input.sourceId, sessionId: input.sessionId, captureEpochId: input.captureEpochId, lastHeartbeatAt: input.lastHeartbeatAt, expiresAt: input.expiresAt };
      const previous = parse(statement("SELECT data FROM capture_leases WHERE source_id=? AND session_id=? AND epoch_id=?").get(input.sourceId, input.sessionId, input.captureEpochId));
      if (previous && previous.expiresAt <= input.lastHeartbeatAt) {
        const report = { id: `lease-expired:${input.captureEpochId}:${previous.expiresAt}`, sourceId: input.sourceId, sessionId: input.sessionId, segmentId: null, captureEpochId: input.captureEpochId, status: "uncertain", reason: "lease_expired", occurredAt: new Date(previous.expiresAt).toISOString(), lostRefs: [], coverageRefs: [], coveredReportIds: [] };
        statement("INSERT OR IGNORE INTO capture_reports(source_id,id,session_id,data) VALUES(?,?,?,?)").run(input.sourceId, report.id, input.sessionId, JSON.stringify(report));
      }
      statement("INSERT INTO capture_leases(source_id,session_id,epoch_id,data) VALUES(?,?,?,?) ON CONFLICT(source_id,session_id,epoch_id) DO UPDATE SET data=excluded.data").run(input.sourceId, input.sessionId, input.captureEpochId, JSON.stringify(data));
      return data;
    });
  }

  const adminOnly = (access) => { if (access?.role !== "admin") throw new MemoryError("FORBIDDEN"); };
  const memory = (id) => parse(statement("SELECT data FROM memories WHERE id=?").get(id));
  const authority = { getSource: source, getConversation: conversation };
  const statuses = ["candidate", "confirmed", "rejected", "superseded", "invalidated"];
  function checkScope(scope, access) {
    if (!scope || !["personal", "project"].includes(scope.kind) || (scope.kind === "project" && !id(scope.projectId))) throw new MemoryError("VALIDATION");
    if (Object.keys(scope).some((field) => !(scope.kind === "personal" ? ["kind"] : ["kind", "projectId"]).includes(field))) throw new MemoryError("VALIDATION");
    if (access?.role === "admin") return;
    if (access?.role !== "reader" || (scope.kind === "personal" ? !access.allowPersonal : !access.allowedProjects.includes(scope.projectId))) throw new MemoryError("FORBIDDEN");
  }
  function checkEvidence(input, access) {
    for (const ref of input.sourceRefs) {
      const origin = authorizeConversation(authority, access, ref?.sourceId, ref?.sessionId);
      if (origin.scopeMapping !== input.scope.kind || (input.scope.kind === "project" && origin.projectId !== input.scope.projectId)) throw new MemoryError("FORBIDDEN");
      if (!getMessage(ref)) throw new MemoryError("CONFLICT");
    }
  }
  function validateMemoryInput(input, access, manual = false) {
    checkScope(input?.scope, access);
    if (!["preference", "project_fact", "decision", "lesson"].includes(input?.category) || typeof input.text !== "string" || !input.text.trim() || [...input.text].length > 2000) throw new MemoryError("VALIDATION");
    if (!manual && (!Array.isArray(input.sourceRefs) || !input.sourceRefs.length || input.sourceRefs.length > 20)) throw new MemoryError("VALIDATION");
  }
  function saveMemory(value) {
    statement("UPDATE memories SET data=? WHERE id=?").run(JSON.stringify(value), value.id);
    return value;
  }
  function newMemory(input, authorship, proposalKey = null) {
    const time = new Date().toISOString();
    const value = { id: randomUUID(), scope: structuredClone(input.scope), category: input.category, text: input.text, status: authorship === "user" ? "confirmed" : "candidate", revision: randomUUID(), sourceRefs: authorship === "user" ? [] : structuredClone(input.sourceRefs), createdAt: time, updatedAt: time, supersedesId: null, authorship };
    statement("INSERT INTO memories(id,proposal_key,data) VALUES(?,?,?)").run(value.id, proposalKey, JSON.stringify(value));
    return value;
  }
  function proposeMemory(input, access) {
    validateMemoryInput(input, access);
    checkEvidence(input, access);
    const refs = [...new Set(input.sourceRefs.map((ref) => JSON.stringify({ sourceId: ref.sourceId, sessionId: ref.sessionId, segmentId: ref.segmentId, messageId: ref.messageId, revision: ref.revision })))].sort().map((ref) => JSON.parse(ref));
    const normalized = { scope: input.scope.kind === "personal" ? { kind: "personal" } : { kind: "project", projectId: input.scope.projectId }, category: input.category, text: input.text, sourceRefs: refs };
    const secret = statement("SELECT value FROM memory_meta WHERE key='proposal-secret'").get().value;
    const identity = createHmac("sha256", secret).update(JSON.stringify(normalized)).digest("hex");
    if (statement("SELECT 1 FROM proposal_tombstones WHERE identity=?").get(identity)) throw new MemoryError("CONFLICT");
    const existing = parse(statement("SELECT data FROM memories WHERE proposal_key=?").get(identity));
    return existing ?? newMemory(normalized, "agent", identity);
  }
  function createManualMemory(input, access) {
    adminOnly(access);
    validateMemoryInput(input, access, true);
    return newMemory(input, "user");
  }
  function changeMemory(memoryId, input, access) {
    adminOnly(access);
    if (!id(memoryId) || !id(input?.expectedRevision) || !["confirm", "edit", "reject", "supersede"].includes(input.action)) throw new MemoryError("VALIDATION");
    return transaction(() => {
      const existing = memory(memoryId);
      if (!existing || existing.revision !== input.expectedRevision) throw new MemoryError("CONFLICT");
      if (["rejected", "invalidated", "superseded"].includes(existing.status)) throw new MemoryError("CONFLICT");
      if (input.action === "confirm" || input.action === "supersede") checkEvidence(existing, access);
      if (input.action === "edit") {
        validateMemoryInput({ ...existing, text: input.text }, access, existing.authorship === "user");
        existing.text = input.text;
      }
      if (input.action === "reject") {
        existing.status = "rejected";
        const row = statement("SELECT proposal_key FROM memories WHERE id=?").get(memoryId);
        if (row.proposal_key) statement("INSERT OR IGNORE INTO proposal_tombstones(identity) VALUES(?)").run(row.proposal_key);
      }
      if (input.action === "confirm" || input.action === "supersede") existing.status = "confirmed";
      if (input.action === "supersede") {
        const previous = memory(input.supersedesId);
        if (!previous || previous.id === memoryId || previous.status !== "confirmed" || JSON.stringify(previous.scope) !== JSON.stringify(existing.scope)) throw new MemoryError("CONFLICT");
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
    if (row.proposal_key) statement("INSERT OR IGNORE INTO proposal_tombstones(identity) VALUES(?)").run(row.proposal_key);
    statement("DELETE FROM memories WHERE id=?").run(row.id);
  }
  function forgetMemory(memoryId, expectedRevision, access) {
    adminOnly(access);
    transaction(() => {
      const row = statement("SELECT id,proposal_key,data FROM memories WHERE id=?").get(memoryId);
      if (!row || parse(row).revision !== expectedRevision) throw new MemoryError("CONFLICT");
      eraseMemory(row);
    });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }
  function invalidateEvidence(ref) {
    for (const row of statement("SELECT data FROM memories").all()) {
      const value = parse(row);
      if (["candidate", "confirmed"].includes(value.status) && value.sourceRefs.some((old) => key(old).every((item, i) => item === key(ref)[i]) && old.revision !== ref.revision)) {
        value.status = "invalidated";
        value.revision = randomUUID();
        value.updatedAt = new Date().toISOString();
        saveMemory(value);
      }
    }
  }
  function listMemories(scope, status, access) {
    adminOnly(access);
    checkScope(scope, access);
    if (!statuses.includes(status)) throw new MemoryError("VALIDATION");
    return statement("SELECT data FROM memories ORDER BY rowid DESC").all().map(parse).filter((value) => value.status === status && value.scope.kind === scope.kind && (scope.kind === "personal" || value.scope.projectId === scope.projectId));
  }
  function searchMemory(scope, query, access) {
    checkScope(scope, access);
    if (typeof query !== "string" || [...query].length > 1000) throw new MemoryError("VALIDATION");
    const results = [];
    for (const row of statement("SELECT data FROM memories ORDER BY rowid DESC").all()) {
      const value = parse(row);
      if (value.status !== "confirmed" || value.scope.kind !== scope.kind || (scope.kind === "project" && value.scope.projectId !== scope.projectId) || !value.text.toLowerCase().includes(query.toLowerCase())) continue;
      try { checkEvidence(value, access); } catch (error) { if (error instanceof MemoryError) continue; throw error; }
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
    for (const row of statement("SELECT source_id,session_id,data FROM conversations ORDER BY rowid DESC").all()) {
      const conversation = parse(row);
      const sourceConfig = source(row.source_id);
      const identity = conversation.agentIdentity ?? sourceConfig?.agentIdentity;
      if (identity?.id && identity.name) agents.set(identity.id, { id: identity.id, name: identity.name });
      if (conversation.projectId) projects.add(conversation.projectId);
      sessions.push({ sourceId: row.source_id, id: row.session_id, title: conversation.title, agentId: identity?.id ?? "", projectId: conversation.projectId });
    }
    return { agents: [...agents.values()].sort((a, b) => a.name.localeCompare(b.name)), sessions, projects: [...projects].sort() };
  }

  return Object.freeze({
    setSource, ingest, getMessage, findMessages, forgetConversation, registerCaptureLease,
    proposeMemory, createManualMemory, changeMemory, forgetMemory, listMemories, searchMemory, listConversationFilters,
    getSource: source,
    listSources() { return statement("SELECT data FROM sources ORDER BY id").all().map(parse); },
    getConversation: conversation,
    getCursor(sourceId, streamId) { return statement("SELECT cursor FROM cursors WHERE source_id=? AND stream_id=?").get(sourceId, streamId)?.cursor ?? null; },
    getCaptureReports(sourceId) { return statement("SELECT data FROM capture_reports WHERE source_id=? ORDER BY rowid").all(sourceId).map(parse); },
    getCaptureLeases(sourceId) { return statement("SELECT data FROM capture_leases WHERE source_id=? ORDER BY rowid").all(sourceId).map(parse); },
    close() { if (!closed) { db.close(); closed = true; } },
  });
}
