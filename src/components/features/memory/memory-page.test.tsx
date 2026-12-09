import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SearchHit } from "@openhands/agent-memory";
import { MemoryPage } from "./memory-page";

vi.mock("#/hooks/query/use-memory-status", () => ({
  useMemoryStatus: () => ({
    data: { state: "ready" },
    isLoading: false,
    error: null,
  }),
}));
vi.mock("#/hooks/query/use-memory-sources", () => ({
  useMemorySources: () => ({ data: [], isLoading: false, error: null }),
}));
vi.mock("#/hooks/query/use-memory-search", () => ({
  useMemorySearch: () => ({
    data: {
      hits: [
        {
          ref: {
            sourceId: "source-a",
            sessionId: "session-a",
            segmentId: "segment-a",
            messageId: "message-a",
            revision: "revision-a",
          },
          title: "Project session",
          agentIdentity: {
            id: "agent-a",
            name: "Test Agent",
            version: null,
            protocolVersion: 1,
          },
          projectId: null,
          sourceTime: null,
          capturedAt: "2026-01-01T00:00:00.000Z",
          text: "Stored conversation message",
          branchStatus: "unknown",
          truncated: false,
        } satisfies SearchHit,
      ],
    },
  }),
}));
describe("memory management page", () => {
  it("shows conversation history and sources without backend coupling", () => {
    render(<MemoryPage />);
    expect(screen.getByRole("tab", { name: /history/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /sources/i })).toBeInTheDocument();
    expect(screen.getByText("Project session")).toBeInTheDocument();
    expect(screen.getByText("Stored conversation message")).toBeInTheDocument();
  });
});
