import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  Backend,
  ResolvedActiveBackend,
} from "#/api/backend-registry/types";
import RunningVersionsService from "#/api/running-versions-service";

const { getServerInfo, getAgentServerClientOptions } = vi.hoisted(() => ({
  getServerInfo: vi.fn(),
  getAgentServerClientOptions: vi.fn(),
}));

vi.mock("#/api/agent-server-client-options", () => ({
  getAgentServerClientOptions,
}));
vi.mock("@openhands/typescript-client/clients", () => ({
  ServerClient: class {
    getServerInfo = getServerInfo;
  },
}));

const localBackend: Backend = {
  id: "local",
  name: "Local",
  host: "http://localhost:8000",
  apiKey: "session-key",
  kind: "local",
};
const localActive: ResolvedActiveBackend = {
  backend: localBackend,
  orgId: null,
};

describe("RunningVersionsService.getBackendVersions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAgentServerClientOptions.mockReturnValue({ host: localBackend.host });
  });

  it("reads the live local Agent Server package versions through the typed client", async () => {
    getServerInfo.mockResolvedValueOnce({
      version: "1.62.0",
      sdk_version: "1.62.1",
      tools_version: "1.62.2",
      workspace_version: "1.62.3",
    });

    await expect(
      RunningVersionsService.getBackendVersions(localActive),
    ).resolves.toEqual({
      serviceVersion: "1.62.0",
      sdkVersion: "1.62.1",
      toolsVersion: "1.62.2",
      workspaceVersion: "1.62.3",
    });

    expect(getAgentServerClientOptions).toHaveBeenCalledOnce();
    expect(getServerInfo).toHaveBeenCalledOnce();
  });

  it("normalizes missing server package versions as unavailable", async () => {
    getServerInfo.mockResolvedValueOnce({ version: " " });

    await expect(
      RunningVersionsService.getBackendVersions(localActive),
    ).resolves.toBeNull();
  });

  it("treats an unavailable backend as a non-fatal missing version result", async () => {
    getServerInfo.mockRejectedValueOnce(new Error("offline"));

    await expect(
      RunningVersionsService.getBackendVersions(localActive),
    ).resolves.toBeNull();
  });
});
