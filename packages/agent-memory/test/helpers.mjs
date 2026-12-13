import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMemoryStore } from "../src/store.mjs";

export async function memoryFixture(t, options = {}) {
  const root = join(tmpdir(), "opencode");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "memory-service-test-"));
  const store = openMemoryStore({
    databasePath: join(directory, "memory.sqlite"),
    ...options,
  });
  const cleanups = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { store, directory, cleanup: (action) => cleanups.push(action) };
}

export function sampleSource(id = "source-a") {
  return {
    id,
    agentIdentity: {
      id: `agent-${id}`,
      name: "Unknown ACP",
      version: null,
      protocolVersion: 1,
    },
    connectionId: `connection-${id}`,
    kind: "acp_relay",
    enabled: true,
    approvedSessions: { mode: "all" },
    allowedProjects: ["project-a", "project-b"],
    allowPersonal: true,
    approvedRoots: [],
  };
}

export function sampleBatch({
  sourceId = "source-a",
  sessionId = "session-a",
  segmentId = "live",
  messageId = "m1",
  text = "统一记忆商业化",
  capturedAt = "2026-12-08T12:00:00Z",
  projectId = "project-a",
} = {}) {
  return {
    conversations: [
      {
        sourceId,
        sessionId,
        title: "人工对话",
        projectId,
        scopeMapping: projectId === null ? "personal" : "project",
        cwd: "",
        activeBranchId: null,
      },
    ],
    segments: [
      {
        id: segmentId,
        sourceId,
        sessionId,
        kind: segmentId === "live" ? "live" : "replay",
        captureEpochId: `epoch-${segmentId}`,
        archived: segmentId !== "live",
        startedAt: capturedAt,
      },
    ],
    messages: [
      {
        sourceId,
        sessionId,
        segmentId,
        messageId,
        revision: "r1",
        role: "assistant",
        text,
        sourceTime: null,
        capturedAt,
        identityKind: "capture",
        parentMessageId: null,
        branchId: null,
        historyKind: segmentId === "live" ? "live" : "replay",
      },
    ],
    captureReports: [],
    streamId: "stream",
    nextCursor: messageId,
  };
}

export function readerAccess() {
  return {
    tokenId: "test-reader",
    role: "reader",
    sourceId: null,
    sessionGrants: [
      {
        sourceId: "source-a",
        sessions: { mode: "selected", sessionIds: ["session-a"] },
      },
    ],
    allowedProjects: ["project-a"],
    allowPersonal: true,
  };
}
