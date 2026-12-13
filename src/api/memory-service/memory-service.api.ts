import {
  createMemoryAdminClient,
  pairMemoryService,
  type MemoryAdminClient,
} from "@openhands/agent-memory";

export const MEMORY_ADMIN_TOKEN_KEY = "openhands-memory-admin-token";
export const MEMORY_INSTANCE_ID = "local";

/** Static/Electron use the same launcher-owned values as Vite, before modules load. */
export function getManagedMemoryRuntimeConfig(): Record<string, string> | null {
  const raw =
    typeof window === "undefined"
      ? undefined
      : (window as Window & { __AGENT_CANVAS_MEMORY_RUNTIME_CONFIG__?: string })
          .__AGENT_CANVAS_MEMORY_RUNTIME_CONFIG__;
  if (!raw) return null;
  try {
    const config: unknown = JSON.parse(raw);
    return config &&
      typeof config === "object" &&
      !Array.isArray(config) &&
      Object.values(config).every((value) => typeof value === "string")
      ? (config as Record<string, string>)
      : null;
  } catch {
    return null;
  }
}

export function getManagedMemoryAdminToken(): string | undefined {
  return (
    getManagedMemoryRuntimeConfig()?.VITE_MEMORY_ADMIN_TOKEN ??
    import.meta.env.VITE_MEMORY_ADMIN_TOKEN
  );
}

export const MEMORY_SERVICE_ENDPOINT =
  getManagedMemoryRuntimeConfig()?.VITE_MEMORY_ENDPOINT ??
  import.meta.env.VITE_MEMORY_ENDPOINT ??
  "http://127.0.0.1:18002";

type MemorySessionStorage = Pick<Storage, "getItem" | "setItem">;

export function bootstrapManagedMemorySession(
  token: string | undefined,
  storage?: MemorySessionStorage | null,
): void {
  if (!token) return;
  const target =
    storage ?? (typeof sessionStorage === "undefined" ? null : sessionStorage);
  if (!target) return;
  target.setItem(MEMORY_ADMIN_TOKEN_KEY, token);
}

export class MemoryServiceAuthError extends Error {
  constructor() {
    super("Memory service pairing is required.");
    this.name = "MemoryServiceAuthError";
  }
}

// One client owns protocol verification for the current session credential.
// Requests still authenticate individually; rotation/logout replaces the owner.
let currentMemoryClient:
  { token: string; client: MemoryAdminClient } | undefined;

export function getMemoryServiceClient(): MemoryAdminClient {
  const token = sessionStorage.getItem(MEMORY_ADMIN_TOKEN_KEY);
  if (!token) {
    currentMemoryClient = undefined;
    throw new MemoryServiceAuthError();
  }
  if (currentMemoryClient?.token !== token) {
    currentMemoryClient = {
      token,
      client: createMemoryAdminClient({
        baseUrl: MEMORY_SERVICE_ENDPOINT,
        token,
      }),
    };
  }
  return currentMemoryClient.client;
}

export async function pairMemoryAdminSession(
  code: string,
): Promise<{ tokenId: string }> {
  const paired = await pairMemoryService({
    baseUrl: MEMORY_SERVICE_ENDPOINT,
    code,
  });
  sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, paired.token);
  return { tokenId: paired.tokenId };
}

export function clearMemoryAdminSession(): void {
  currentMemoryClient = undefined;
  sessionStorage.removeItem(MEMORY_ADMIN_TOKEN_KEY);
}
