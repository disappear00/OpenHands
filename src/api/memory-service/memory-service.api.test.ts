import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const client = {
    listSources: vi.fn(),
    searchConversations: vi.fn(),
    revokeToken: vi.fn(),
  };
  return {
    client,
    createMemoryAdminClient: vi.fn(() => client),
    pairMemoryService: vi.fn(),
  };
});

vi.mock("@openhands/agent-memory", () => ({
  createMemoryAdminClient: mocks.createMemoryAdminClient,
  pairMemoryService: mocks.pairMemoryService,
}));

import {
  clearMemoryAdminSession,
  getMemoryServiceClient,
  pairMemoryAdminSession,
  MEMORY_ADMIN_TOKEN_KEY,
  MEMORY_SERVICE_ENDPOINT,
} from "./memory-service.api";

describe("memory service owner", () => {
  beforeEach(() => {
    clearMemoryAdminSession();
    sessionStorage.clear();
    vi.clearAllMocks();
  });

  it("keeps the memory target fixed when active backend state changes", () => {
    sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, "admin-session-token");
    expect(getMemoryServiceClient()).toBe(mocks.client);
    expect(mocks.createMemoryAdminClient).toHaveBeenCalledWith({
      baseUrl: MEMORY_SERVICE_ENDPOINT,
      token: "admin-session-token",
    });
  });

  it("does not read sources before a valid pairing exists", () => {
    expect(() => getMemoryServiceClient()).toThrow(/pair/i);
    expect(mocks.client.listSources).not.toHaveBeenCalled();
  });

  it("stores pairing only in session storage and clears it on logout", async () => {
    mocks.pairMemoryService.mockResolvedValue({
      token: "fresh-token",
      tokenId: "token-id",
      credentialFile: "/private/credential",
    });
    await expect(pairMemoryAdminSession("one-time-code")).resolves.toEqual({
      tokenId: "token-id",
    });
    expect(sessionStorage.getItem(MEMORY_ADMIN_TOKEN_KEY)).toBe("fresh-token");
    clearMemoryAdminSession();
    expect(sessionStorage.getItem(MEMORY_ADMIN_TOKEN_KEY)).toBeNull();
  });
});
