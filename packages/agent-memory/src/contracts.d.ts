export type AgentIdentity = {
  id: string;
  name: string;
  version: string | null;
  protocolVersion: number | null;
};
export type SessionSelection =
  { mode: "selected"; sessionIds: string[] } | { mode: "all" };
export type SessionGrant = { sourceId: string; sessions: SessionSelection };
export type SourceRef = {
  sourceId: string;
  sessionId: string;
  segmentId: string;
  messageId: string;
  revision: string;
};
export type IngestionMode = "live" | "initial_sync" | "backfill" | "unknown";
export type MessageCompletion = "complete" | "incomplete" | "unknown";
export type TextMessage = SourceRef & {
  role: "user" | "assistant";
  text: string;
  sourceTime: string | null;
  capturedAt: string;
  identityKind: "provider" | "capture";
  parentMessageId: string | null;
  branchId: string | null;
  historyKind: "live" | "replay";
  ingestionMode?: IngestionMode;
  completion?: MessageCompletion;
};
export type Conversation = {
  sourceId: string;
  sessionId: string;
  title: string;
  projectId: string | null;
  scopeMapping: "unmapped" | "personal" | "project";
  cwd: string;
  activeBranchId: string | null;
  agentIdentity?: AgentIdentity;
};
export type SourceConfig = {
  id: string;
  agentIdentity: AgentIdentity;
  connectionId: string;
  kind: "agent_server" | "acp_relay";
  enabled: boolean;
  approvedSessions: SessionSelection;
  allowedProjects: string[];
  allowPersonal: boolean;
  approvedRoots: string[];
  /** Collect Agent Server conversation history regardless of workspace directory. */
  captureAllWorkspaces?: boolean;
  scopeMappings?: Array<{ root: string; scope: Scope }>;
  eventTimeZone?: string;
};
export type CaptureSegment = {
  id: string;
  sourceId: string;
  sessionId: string;
  kind: "live" | "replay";
  captureEpochId: string;
  archived: boolean;
  startedAt: string;
};
export type CaptureReport = {
  id: string;
  sourceId: string;
  sessionId: string;
  segmentId: string | null;
  captureEpochId: string;
  status: "gap" | "uncertain" | "complete";
  reason:
    | "buffer_overflow"
    | "relay_exit"
    | "journal_overflow"
    | "lease_expired"
    | "verified_backfill";
  occurredAt: string;
  lostRefs: SourceRef[];
  coverageRefs: SourceRef[];
  coveredReportIds: string[];
};
export type IngestBatch = {
  conversations: Conversation[];
  segments: CaptureSegment[];
  messages: TextMessage[];
  captureReports: CaptureReport[];
  streamId: string;
  nextCursor: string | null;
  syncState?: "syncing" | "ready";
};
export type IngestResult = {
  inserted: number;
  updated: number;
  skipped: number;
  acceptedCursor: string | null;
};
export type MessageChange = {
  id: number;
  ref: SourceRef;
  changeKind: "inserted" | "updated" | "deleted" | "completed";
  ingestionMode: IngestionMode;
  completion: MessageCompletion;
  createdAt: string;
};
export type EmotionKeywordRules = {
  distress: string[];
  positive: string[];
  highIntensity: string[];
};
export const DEFAULT_EMOTION_KEYWORDS: Readonly<{
  distress: readonly string[];
  positive: readonly string[];
  highIntensity: readonly string[];
}>;
export type CompanionSettings = {
  closenessAnchors?: MichoClosenessAnchor[];
  modelAnalysisEnabled?: boolean;
  timeZone?: string;
  importantDates?: Array<{ id: string; label: string; monthDay: string }>;
  analysisEnabled: boolean;
  proactiveContactEnabled: boolean;
  /** Deprecated legacy fields; the personality worker does not use fixed contact limits. */
  cooldownMs?: number;
  dailyLimit?: number;
  observationTtlMs?: number;
  quietHours?: { start: string; end: string } | null;
  michoSourceIds?: string[];
  keywordRules?: EmotionKeywordRules;
};
export type EmotionObservation = {
  id: string;
  ref: SourceRef;
  signal: "none" | "distress" | "positive";
  intensity: "low" | "medium" | "high" | "unknown";
  confidence: "low" | "medium" | "high" | "unknown";
  target: "self" | "other" | "quoted" | "unknown";
  suggestedAction: "none" | "check_in" | "celebrate";
  analyzerVersion: string;
  status: "active" | "expired" | "retracted";
  expiresAt: string;
  createdAt: string;
};
export type CareIntent = {
  id: string;
  observationId: string;
  ref: SourceRef;
  reason: string;
  status: "queued" | "processing" | "dispatched" | "cancelled" | "failed";
  createdAt: string;
  notBefore: number;
  conversationId?: string;
  dispatchedAt?: string;
};
export function createMichoCarePrompt(text: string): string;
export function isMichoCarePrompt(text: unknown): boolean;
export type CareFeedback = "helpful" | "not_now" | "incorrect" | "dismissed";
export type MichoSessionBinding = {
  conversationId: string;
  profileId: string;
  backendId: string | null;
  updatedAt: string;
};
/** Stable role owner; no active or permanent conversation belongs here. */
export type MichoIdentity = {
  profileId: string;
  backendId: string | null;
  updatedAt: string;
};
export type SearchInput = {
  query: string;
  agentIdentityId?: string;
  agentName?: string;
  sourceId?: string;
  sessionId?: string;
  projectId?: string;
  from?: string;
  to?: string;
  sort: "recent" | "relevance";
  limit?: number;
  cursor?: string;
  includeArchivedBranches?: boolean;
  includeArchivedSegments?: boolean;
};
export type SearchHit = {
  ref: SourceRef;
  title: string;
  agentIdentity: AgentIdentity;
  projectId: string | null;
  sourceTime: string | null;
  capturedAt: string;
  text: string;
  branchStatus: "active" | "archived" | "unknown";
  truncated: boolean;
};
export type SearchPage = {
  hits: SearchHit[];
  nextCursor: string | null;
  truncated: boolean;
};
export type ConversationFilters = {
  agents: Array<{ id: string; name: string }>;
  sessions: Array<{
    sourceId: string;
    id: string;
    title: string;
    agentId: string;
    projectId: string | null;
  }>;
  projects: string[];
};
export type Excerpt = { messages: SearchHit[]; truncated: boolean };
export type SourceStatus = {
  sourceId: string;
  state:
    | "paused"
    | "syncing"
    | "ready"
    | "unavailable"
    | "unsupported"
    | "capture_gap"
    | "completeness_unknown";
  lastSyncAt: string | null;
  lastErrorCode: string | null;
  outstandingReportIds: string[];
};
export type Access = {
  tokenId: string;
  role: "admin" | "reader" | "source";
  sourceId: string | null;
  sessionGrants: SessionGrant[];
  allowedProjects: string[];
  allowPersonal: boolean;
  allowUnmapped?: boolean;
};
export type MemoryClient = {
  getMichoContext(
    input: MichoContextInput,
    options?: { signal?: AbortSignal },
  ): Promise<MichoContext>;
  searchCompanionEvents(
    input: MichoContextInput,
    options?: { signal?: AbortSignal },
  ): Promise<{ items: CompanionHistoryItem[]; truncated: boolean }>;
  searchConversations(
    input: SearchInput,
    options?: { signal?: AbortSignal },
  ): Promise<SearchPage>;
  getExcerpt(
    ref: SourceRef,
    options?: { signal?: AbortSignal },
  ): Promise<Excerpt>;
};
export type SourceView = { config: SourceConfig; status: SourceStatus };
export type MemoryAdminClient = MemoryClient & {
  getMichoIdentity(): Promise<MichoIdentity | null>;
  setMichoIdentity(identity: MichoIdentity): Promise<MichoIdentity>;
  openMichoCardChat(
    id: string,
    identity: MichoIdentity,
  ): Promise<{ conversationId: string; profileId: string; backendId: string }>;
  getMichoPersonality(): Promise<MichoPersonalityView>;
  setMichoCloseness(input: {
    binding: MichoIdentity | MichoSessionBinding;
    score: number;
    expectedRevision: number;
  }): Promise<MichoPersonalityView["state"]>;
  provideMichoFeedback(
    id: string,
    feedback: CareFeedback,
  ): Promise<MichoTimelineEvent>;
  listConversationFilters(): Promise<ConversationFilters>;
  listSources(): Promise<SourceView[]>;
  setSource(input: SourceConfig): Promise<SourceView>;
  pauseSource(sourceId: string, paused: boolean): Promise<SourceView>;
  revokeToken(tokenId: string): Promise<void>;
  getCompanionSettings(): Promise<CompanionSettings>;
  setCompanionSettings(settings: CompanionSettings): Promise<CompanionSettings>;
  listEmotionObservations(
    status?: EmotionObservation["status"],
  ): Promise<EmotionObservation[]>;
  listCareIntents(status?: CareIntent["status"]): Promise<CareIntent[]>;
  provideCareFeedback(
    intentId: string,
    feedback: CareFeedback,
    expectedStatus?: CareIntent["status"],
  ): Promise<CareIntent>;
  getMichoSession(): Promise<MichoSessionBinding | null>;
  clearMichoSession(
    conversationId: string,
    backendId: string | null,
  ): Promise<void>;
  setMichoSession(binding: MichoSessionBinding): Promise<MichoSessionBinding>;
  migrateMichoSession(input: {
    from: MichoSessionBinding;
    to: MichoSessionBinding;
  }): Promise<MichoSessionBinding>;
};
export type MemoryErrorCode =
  | "VALIDATION"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "CONFLICT"
  | "UNAVAILABLE"
  | "UNSUPPORTED_SOURCE";
export class MemoryError extends Error {
  readonly code: MemoryErrorCode;
  readonly status: number | undefined;
  constructor(code: MemoryErrorCode, status?: number);
}
export function createMemoryClient(options: {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
}): MemoryClient;
export function createMemoryAdminClient(options: {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
}): MemoryAdminClient;
export function pairMemoryService(options: {
  baseUrl: string;
  code: string;
  timeoutMs?: number;
}): Promise<{ token: string; tokenId: string; credentialFile: string }>;

export const MICHO_EXECUTION_TAG: string;
export const MICHO_AGENT_NAME: string;
export const MICHO_INTERNAL_SUFFIX: string;
export type MichoClosenessAnchor = { score: 30 | 60 | 90; description: string };
export const DEFAULT_MICHO_CLOSENESS_ANCHORS: readonly Readonly<MichoClosenessAnchor>[];
export const MAX_MICHO_ANCHOR_DESCRIPTION_LENGTH: number;
export function buildMichoPersona(persona: string): string;
export function getMichoUserPersona(persona: string | null | undefined): string;
export const MICHO_RELATIONSHIP_DIMENSIONS: readonly MichoRelationshipDimension[];
export type MichoRelationshipDimension =
  | "familiarity"
  | "communicationQuality"
  | "trust"
  | "personaFit"
  | "proactiveReceptivity"
  | "continuity";
export type MichoTimelineEvent = {
  id: string;
  kind: "relationship" | "cooldown" | "supplement" | "care" | "suppressed";
  cooldownRequest?: { minutes: number; evidence: string; applied: boolean };
  status: "generated" | "suppressed" | "retracted";
  userRef: SourceRef;
  answerRef: SourceRef | null;
  response: string | null;
  reason: string;
  createdAt: string;
  closenessChange: number;
  dimensionChanges: Record<MichoRelationshipDimension, number>;
  nextEligibleAt: string | null;
  feedback?: CareFeedback;
  directDelivery?: {
    status:
      "skipped" | "pending" | "sending" | "failed" | "dispatched" | "cancelled";
    lastErrorCode?: string | null;
  };
  chat?: {
    status: "unopened" | "creating" | "failed" | "ready";
    conversationId: string;
  };
};
export type MichoPersonalityView = {
  binding:
    (MichoIdentity & { conversationId?: string }) | MichoSessionBinding | null;
  state: {
    closeness: number;
    dimensions: Record<MichoRelationshipDimension, number>;
    revision: number;
    lastDirectInteractionAt: string | null;
    nextEligibleAt: string | null;
    /** Legacy compatibility field; the managed cooldown-only worker clears it. */
    contactPaused: boolean;
    updatedAt: string | null;
    manualCloseness?: { score: number; setAt: string };
  };
  timeline: MichoTimelineEvent[];
};
export type MichoContextInput = {
  sourceId: string;
  sessionId: string;
  query?: string;
  limit?: number;
  from?: string;
  to?: string;
};
export type CompanionHistoryItem = {
  id: string;
  userRef: SourceRef;
  answerRef: SourceRef | null;
  content: string;
  feedback: CareFeedback | null;
  createdAt: string;
};
export type MichoContext = {
  relationship: {
    lastDirectInteractionAt: string | null;
    preferences: Array<{ id: string; text: string }>;
    feedback: Record<CareFeedback, number>;
    inferredCloseness: null;
    closeness?: number;
    dimensions?: Record<MichoRelationshipDimension, number>;
    nextEligibleAt?: string | null;
    contactPaused?: boolean;
    closenessAnchors?: MichoClosenessAnchor[];
  };
  temporal: {
    now?: string;
    timeZone: string;
    localDate: string;
    localTime: string;
    isWeekend: boolean;
    calendarHints: string[];
    importantDates: Array<{ id: string; label: string; monthDay: string }>;
  };
  memories: Array<{
    id: string;
    text: string;
    category: string;
    sourceRefs: SourceRef[];
    updatedAt: string;
  }>;
  companionHistory: CompanionHistoryItem[];
  emotionTrend: Array<{
    signal: string;
    intensity: string;
    createdAt: string;
    weight: number;
  }>;
  truncated: boolean;
};
