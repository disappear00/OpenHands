import { createHash } from "node:crypto";
import { MemoryError } from "./client.mjs";
import { MICHO_AGENT_NAME } from "./companion-constants.mjs";

const validId = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 512;
const clipped = (value, limit) => [...value].slice(0, limit).join("");

function intersectSessions(a, b) {
  if (a.mode === "all") return b;
  if (b.mode === "all") return a;
  return {
    mode: "selected",
    sessionIds: a.sessionIds.filter((id) => b.sessionIds.includes(id)),
  };
}

/** One source/session/scope policy, reused for retrieval and evidence reads. */
export function authorizedGrants(store, access) {
  if (access?.role === "admin") return undefined;
  if (access?.role !== "reader" || !Array.isArray(access.sessionGrants))
    throw new MemoryError("FORBIDDEN");
  const grants = [];
  for (const entry of access.sessionGrants) {
    const source = store.getSource(entry.sourceId);
    if (!source?.enabled) continue;
    const sessions = intersectSessions(entry.sessions, source.approvedSessions);
    if (sessions.mode === "selected" && !sessions.sessionIds.length) continue;
    grants.push({
      sourceId: source.id,
      sessions,
      allowPersonal: Boolean(access.allowPersonal && source.allowPersonal),
      allowUnmapped: Boolean(access.allowUnmapped),
      projects: access.allowedProjects.filter((id) =>
        source.allowedProjects.includes(id),
      ),
    });
  }
  return grants;
}

export function authorizeConversation(store, access, sourceId, sessionId) {
  if (!validId(sourceId) || !validId(sessionId))
    throw new MemoryError("VALIDATION");
  const conversation = store.getConversation(sourceId, sessionId);
  if (!conversation) throw new MemoryError("FORBIDDEN");
  const grants = authorizedGrants(store, access);
  if (grants === undefined) return conversation;
  const allowed = grants.some(
    (grant) =>
      grant.sourceId === sourceId &&
      (grant.sessions.mode === "all" ||
        grant.sessions.sessionIds.includes(sessionId)) &&
      (conversation.scopeMapping === "personal"
        ? grant.allowPersonal
        : conversation.scopeMapping === "project"
          ? grant.projects.includes(conversation.projectId)
          : conversation.scopeMapping === "unmapped" && grant.allowUnmapped),
  );
  if (!allowed) throw new MemoryError("FORBIDDEN");
  return conversation;
}

function formatHit(store, row) {
  const conversation = store.getConversation(row.sourceId, row.sessionId);
  const source = store.getSource(row.sourceId);
  const identity = conversation.agentIdentity ?? source.agentIdentity;
  const title = clipped(conversation.title, 256);
  const text = clipped(row.text, 2000);
  const version =
    identity.version === null ? null : clipped(identity.version, 128);
  const archived =
    row.archived ||
    Boolean(
      row.branchId &&
      conversation.activeBranchId &&
      row.branchId !== conversation.activeBranchId,
    );
  return {
    ref: {
      sourceId: row.sourceId,
      sessionId: row.sessionId,
      segmentId: row.segmentId,
      messageId: row.messageId,
      revision: row.revision,
    },
    title,
    agentIdentity: {
      id: identity.id,
      name: clipped(identity.name, 128),
      version,
      protocolVersion: identity.protocolVersion,
    },
    projectId: conversation.projectId,
    sourceTime: row.sourceTime,
    capturedAt: row.capturedAt,
    text,
    branchStatus: archived ? "archived" : row.branchId ? "active" : "unknown",
    truncated:
      title !== conversation.title ||
      text !== row.text ||
      version !== identity.version,
  };
}

function date(value) {
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    !/(Z|[+-]\d\d:\d\d)$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    throw new MemoryError("VALIDATION");
  return new Date(value).toISOString();
}

function cursor(value, fingerprint) {
  if (value === undefined) return undefined;
  try {
    if (typeof value !== "string" || value.length > 4096) throw new Error();
    const decoded = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    );
    if (
      decoded.fingerprint !== fingerprint ||
      !Number.isFinite(decoded.expiresAt) ||
      decoded.expiresAt <= Date.now() ||
      !Number.isInteger(decoded.rowId) ||
      decoded.rowId < 1 ||
      !Number.isFinite(decoded.score) ||
      typeof decoded.time !== "string" ||
      !Number.isFinite(Date.parse(decoded.time))
    )
      throw new Error();
    return decoded;
  } catch {
    throw new MemoryError("VALIDATION");
  }
}

export function searchConversations(store, input, access) {
  if (
    !input ||
    typeof input.query !== "string" ||
    [...input.query].length > 1000 ||
    !["recent", "relevance"].includes(input.sort)
  )
    throw new MemoryError("VALIDATION");
  const limit = input.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new MemoryError("VALIDATION");
  for (const field of [
    "sourceId",
    "sessionId",
    "projectId",
    "agentIdentityId",
    "agentName",
  ])
    if (input[field] !== undefined && !validId(input[field]))
      throw new MemoryError("VALIDATION");
  for (const field of ["includeArchivedBranches", "includeArchivedSegments"])
    if (input[field] !== undefined && typeof input[field] !== "boolean")
      throw new MemoryError("VALIDATION");
  const grants = authorizedGrants(store, access);
  if (
    grants &&
    input.sourceId &&
    !grants.some((grant) => grant.sourceId === input.sourceId)
  )
    throw new MemoryError("FORBIDDEN");
  if (
    access.role !== "admin" &&
    input.projectId &&
    !access.allowedProjects.includes(input.projectId)
  )
    throw new MemoryError("FORBIDDEN");
  const filters = {
    query: input.query,
    sort: input.sort,
    sourceId: input.sourceId,
    sessionId: input.sessionId,
    projectId: input.projectId,
    agentIdentityId: input.agentIdentityId,
    agentName: input.agentName,
    from: date(input.from),
    to: date(input.to),
    includeArchivedSegments: Boolean(input.includeArchivedSegments),
    includeArchivedBranches: Boolean(input.includeArchivedBranches),
  };
  // Micho is a stable role, not whichever current profile happens to reuse its
  // old name. Resolve this one canonical alias without broadening source grants.
  // Explicit agent IDs keep the generic search contract unchanged.
  if (
    !input.agentIdentityId &&
    input.agentName?.toLowerCase() === MICHO_AGENT_NAME
  ) {
    const owner = store.getMichoOwner?.();
    if (owner?.profileId) {
      filters.agentIdentityId = owner.profileId;
      filters.agentName = undefined;
    }
  }
  if (filters.from && filters.to && filters.from >= filters.to)
    throw new MemoryError("VALIDATION");
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ filters, grants, tokenId: access.tokenId }))
    .digest("hex");
  const after = cursor(input.cursor, fingerprint);
  const rows = store.findMessages({
    ...filters,
    grants,
    after,
    limit: limit + 1,
  });
  const page = { hits: [], nextCursor: null, truncated: false };
  let last;
  for (const row of rows.slice(0, limit)) {
    const hit = formatHit(store, row);
    page.hits.push(hit);
    if (page.hits.length === 1 && [...JSON.stringify(page)].length > 5500) {
      const points = [...hit.text];
      hit.truncated = true;
      let low = 0,
        high = points.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        hit.text = points.slice(0, middle).join("");
        if ([...JSON.stringify(page)].length <= 5500) low = middle;
        else high = middle - 1;
      }
      hit.text = points.slice(0, low).join("");
      if ([...JSON.stringify(page)].length > 5500)
        throw new MemoryError("VALIDATION");
    }
    if ([...JSON.stringify(page)].length > 5500) {
      page.hits.pop();
      break;
    }
    last = row;
    page.truncated ||= hit.truncated;
  }
  if (last && rows.length > page.hits.length) {
    page.nextCursor = Buffer.from(
      JSON.stringify({
        fingerprint,
        rowId: last.rowId,
        time: last.effectiveTime,
        score: last.score,
        expiresAt: after?.expiresAt ?? Date.now() + 900000,
      }),
    ).toString("base64url");
    page.truncated = true;
  }
  return page;
}

export function getExcerpt(store, ref, access) {
  authorizeConversation(store, access, ref?.sourceId, ref?.sessionId);
  const message = store.getMessage(ref);
  if (!message) throw new MemoryError("CONFLICT", 409);
  const rows = store.findMessages({
    sourceId: ref.sourceId,
    sessionId: ref.sessionId,
    segmentId: ref.segmentId,
    messageId: ref.messageId,
    includeArchivedSegments: true,
    includeArchivedBranches: true,
    limit: 1,
  });
  const hit = formatHit(store, rows[0]);
  return { messages: [hit], truncated: hit.truncated };
}
