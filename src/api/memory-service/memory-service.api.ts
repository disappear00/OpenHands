import {
  createMemoryAdminClient,
  pairMemoryService,
  type MemoryAdminClient,
} from "@openhands/agent-memory";

export const MEMORY_ADMIN_TOKEN_KEY = "openhands-memory-admin-token";
export const MEMORY_SERVICE_ENDPOINT =
  import.meta.env.VITE_MEMORY_ENDPOINT ?? "http://127.0.0.1:18002";

export class MemoryServiceAuthError extends Error {
  constructor() {
    super("Memory service pairing is required.");
    this.name = "MemoryServiceAuthError";
  }
}

export function getMemoryServiceClient(): MemoryAdminClient {
  const token = sessionStorage.getItem(MEMORY_ADMIN_TOKEN_KEY);
  if (!token) throw new MemoryServiceAuthError();
  return createMemoryAdminClient({ baseUrl: MEMORY_SERVICE_ENDPOINT, token });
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
  sessionStorage.removeItem(MEMORY_ADMIN_TOKEN_KEY);
}
