export type AgentIdentity = { id: string; name: string; version: string | null; protocolVersion: number | null };
export type Scope = { kind: "personal" } | { kind: "project"; projectId: string };
export type SessionSelection = { mode: "selected"; sessionIds: string[] } | { mode: "all" };
export type SessionGrant = { sourceId: string; sessions: SessionSelection };
export type SourceRef = { sourceId: string; sessionId: string; segmentId: string; messageId: string; revision: string };
export type TextMessage = SourceRef & { role: "user" | "assistant"; text: string; sourceTime: string | null; capturedAt: string; identityKind: "provider" | "capture"; parentMessageId: string | null; branchId: string | null; historyKind: "live" | "replay" };
export type Conversation = { sourceId: string; sessionId: string; title: string; projectId: string | null; scopeMapping: "unmapped" | "personal" | "project"; cwd: string; activeBranchId: string | null; agentIdentity?: AgentIdentity };
export type SourceConfig = { id: string; agentIdentity: AgentIdentity; connectionId: string; kind: "agent_server" | "acp_relay"; enabled: boolean; approvedSessions: SessionSelection; allowedProjects: string[]; allowPersonal: boolean; approvedRoots: string[]; scopeMappings?: Array<{ root: string; scope: Scope }> };
export type CaptureSegment = { id: string; sourceId: string; sessionId: string; kind: "live" | "replay"; captureEpochId: string; archived: boolean; startedAt: string };
export type CaptureReport = { id: string; sourceId: string; sessionId: string; segmentId: string | null; captureEpochId: string; status: "gap" | "uncertain" | "complete"; reason: "buffer_overflow" | "relay_exit" | "journal_overflow" | "lease_expired" | "verified_backfill"; occurredAt: string; lostRefs: SourceRef[]; coverageRefs: SourceRef[]; coveredReportIds: string[] };
export type IngestBatch = { conversations: Conversation[]; segments: CaptureSegment[]; messages: TextMessage[]; captureReports: CaptureReport[]; streamId: string; nextCursor: string | null; syncState?: "syncing" | "ready" };
export type IngestResult = { inserted: number; updated: number; skipped: number; acceptedCursor: string | null };
export type SearchInput = { query: string; agentIdentityId?: string; agentName?: string; sourceId?: string; sessionId?: string; projectId?: string; from?: string; to?: string; sort: "recent" | "relevance"; limit?: number; cursor?: string; includeArchivedBranches?: boolean; includeArchivedSegments?: boolean };
export type SearchHit = { ref: SourceRef; title: string; agentIdentity: AgentIdentity; projectId: string | null; sourceTime: string | null; capturedAt: string; text: string; branchStatus: "active" | "archived" | "unknown"; truncated: boolean };
export type SearchPage = { hits: SearchHit[]; nextCursor: string | null; truncated: boolean };
export type ConversationFilters = {
  agents: Array<{ id: string; name: string }>;
  sessions: Array<{ sourceId: string; id: string; title: string; agentId: string; projectId: string | null }>;
  projects: string[];
};
export type Excerpt = { messages: SearchHit[]; truncated: boolean };
export type MemoryRecord = { id: string; scope: Scope; category: "preference" | "project_fact" | "decision" | "lesson"; text: string; status: "candidate" | "confirmed" | "rejected" | "superseded" | "invalidated"; revision: string; sourceRefs: SourceRef[]; createdAt: string; updatedAt: string; supersedesId: string | null; authorship: "user" | "agent" };
export type MemoryProposal = Pick<MemoryRecord, "scope" | "category" | "text" | "sourceRefs">;
export type MemoryChange = { action: "confirm" | "edit" | "reject" | "supersede"; expectedRevision: string; text?: string; supersedesId?: string };
export type SourceStatus = { sourceId: string; state: "paused" | "syncing" | "ready" | "unavailable" | "unsupported" | "capture_gap" | "completeness_unknown"; lastSyncAt: string | null; lastErrorCode: string | null; outstandingReportIds: string[] };
export type Access = { tokenId: string; role: "admin" | "reader" | "source"; sourceId: string | null; sessionGrants: SessionGrant[]; allowedProjects: string[]; allowPersonal: boolean; allowUnmapped?: boolean };
export type MemoryClient = {
  searchConversations(input: SearchInput, options?: { signal?: AbortSignal }): Promise<SearchPage>;
  getExcerpt(ref: SourceRef, options?: { signal?: AbortSignal }): Promise<Excerpt>;
  searchMemory(scope: Scope, query: string, options?: { signal?: AbortSignal }): Promise<MemoryRecord[]>;
  proposeMemory(input: MemoryProposal, options?: { signal?: AbortSignal }): Promise<MemoryRecord>;
};
export type SourceView = { config: SourceConfig; status: SourceStatus };
export type MemoryAdminClient = MemoryClient & {
  listConversationFilters(): Promise<ConversationFilters>;
  listSources(): Promise<SourceView[]>;
  setSource(input: SourceConfig): Promise<SourceView>;
  pauseSource(sourceId: string, paused: boolean): Promise<SourceView>;
  revokeToken(tokenId: string): Promise<void>;
  listMemories(scope: Scope, status: MemoryRecord["status"]): Promise<MemoryRecord[]>;
  changeMemory(id: string, input: MemoryChange): Promise<MemoryRecord>;
  forgetMemory(id: string, expectedRevision: string): Promise<void>;
  createManualMemory(input: Omit<MemoryProposal,"sourceRefs">): Promise<MemoryRecord>;
};
export type MemoryErrorCode = "VALIDATION" | "UNAUTHORIZED" | "FORBIDDEN" | "CONFLICT" | "UNAVAILABLE" | "UNSUPPORTED_SOURCE";
export class MemoryError extends Error {
  readonly code: MemoryErrorCode;
  readonly status: number | undefined;
  constructor(code: MemoryErrorCode, status?: number);
}
export function createMemoryClient(options: { baseUrl: string; token: string; timeoutMs?: number }): MemoryClient;
export function createMemoryAdminClient(options: { baseUrl: string; token: string; timeoutMs?: number }): MemoryAdminClient;
export function pairMemoryService(options: { baseUrl: string; code: string; timeoutMs?: number }): Promise<{ token: string; tokenId: string; credentialFile: string }>;
