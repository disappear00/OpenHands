import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SearchHit } from "@openhands/agent-memory";
import { MemoryPage } from "./memory-page";
import { I18nKey } from "#/i18n/declaration";

vi.mock("#/hooks/query/use-memory-status", () => ({
  useMemoryStatus: () => ({
    data: { state: "ready" },
    isLoading: false,
    error: null,
  }),
}));
vi.mock("#/hooks/query/use-memory-filters", () => ({
  useMemoryFilters: () => ({
    data: {
      agents: [{ id: "agent-a", name: "Test Agent" }],
      sessions: [
        {
          sourceId: "source-a",
          id: "session-a",
          title: "Project session",
          agentId: "agent-a",
          projectId: null,
        },
      ],
      projects: [],
    },
    error: null,
  }),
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
vi.mock("#/hooks/query/use-memory-companion", () => ({
  useMemoryCompanionSettings: () => ({
    data: {
      analysisEnabled: false,
      proactiveContactEnabled: false,
      cooldownMs: 3600000,
      dailyLimit: 3,
      observationTtlMs: 86400000,
      quietHours: null,
      michoSourceIds: [],
    },
    isError: false,
  }),
  useMemoryEmotionObservations: () => ({ data: [] }),
  useMemoryCareIntents: () => ({ data: [] }),
}));
vi.mock("#/hooks/mutation/use-memory-companion-settings", () => ({
  useUpdateMemoryCompanionSettings: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));
vi.mock("#/hooks/mutation/use-memory-care-feedback", () => ({
  useMemoryCareFeedback: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));
vi.mock("#/hooks/query/use-micho-profile", () => ({
  useMichoProfile: () => ({ data: null }),
}));
vi.mock("#/hooks/mutation/use-ensure-micho-profile", () => ({
  useEnsureMichoProfile: () => ({ mutate: vi.fn(), isPending: false }),
}));
describe("memory management page", () => {
  it("shows structured conversation history and its filters", () => {
    render(<MemoryPage />);
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(screen.getAllByRole("combobox")).toHaveLength(3);
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(
      screen.getByRole("heading", { name: I18nKey.MEMORY$MICHO_TITLE }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Project session")).not.toHaveLength(0);
    expect(screen.getByText("Stored conversation message")).toBeInTheDocument();
  });
});
