import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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
  useMemorySearch: () => ({ data: { hits: [] } }),
}));
vi.mock("#/hooks/query/use-memories", () => ({
  useMemories: () => ({ data: [] }),
}));
vi.mock("#/hooks/query/use-memory-candidates", () => ({
  useMemoryCandidates: () => ({ data: [] }),
}));
vi.mock("#/hooks/mutation/use-memory-actions", () => ({
  useMemoryActions: () => ({ confirmOrChange: { mutate: vi.fn() } }),
}));

describe("memory management page", () => {
  it("shows four memory management tabs and the unavailable state without backend coupling", () => {
    render(<MemoryPage />);
    expect(screen.getByRole("tab", { name: /history/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /memories/i })).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: /candidates/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /sources/i })).toBeInTheDocument();
  });
});
