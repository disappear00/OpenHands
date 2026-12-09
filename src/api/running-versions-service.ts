import { ServerClient } from "@openhands/typescript-client/clients";
import { getAgentServerClientOptions } from "#/api/agent-server-client-options";
import { getActiveBackend } from "#/api/backend-registry/active-store";
import type { ResolvedActiveBackend } from "#/api/backend-registry/types";

export interface BackendRunningVersions {
  serviceVersion: string | null;
  sdkVersion: string | null;
  toolsVersion: string | null;
  workspaceVersion: string | null;
}

interface ServerInfoResponse {
  version?: unknown;
  app_version?: unknown;
  sdk_version?: unknown;
  tools_version?: unknown;
  workspace_version?: unknown;
}

function normalizeVersion(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const version = value.trim();
  return version && version.toLowerCase() !== "unknown" ? version : null;
}

function normalizeServerInfo(
  info: ServerInfoResponse,
): BackendRunningVersions | null {
  const versions = {
    serviceVersion: normalizeVersion(info.version ?? info.app_version),
    sdkVersion: normalizeVersion(info.sdk_version),
    toolsVersion: normalizeVersion(info.tools_version),
    workspaceVersion: normalizeVersion(info.workspace_version),
  };
  return Object.values(versions).some(Boolean) ? versions : null;
}

class RunningVersionsService {
  static async getBackendVersions(
    active: ResolvedActiveBackend = getActiveBackend(),
  ): Promise<BackendRunningVersions | null> {
    try {
      const options = getAgentServerClientOptions({
        host: active.backend.host,
        sessionApiKey: active.backend.apiKey,
        timeout: 5000,
      });
      const info: ServerInfoResponse = await new ServerClient(
        options,
      ).getServerInfo();

      return normalizeServerInfo(info);
    } catch {
      return null;
    }
  }
}

export default RunningVersionsService;
