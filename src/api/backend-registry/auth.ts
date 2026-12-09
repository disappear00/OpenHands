import type { Backend } from "./types";

/**
 * Build the auth headers to send to a backend.
 *
 * Local Agent Server uses `X-Session-API-Key`.
 */
export function buildAuthHeaders(backend: Backend): Record<string, string> {
  if (!backend.apiKey) return {};

  return { "X-Session-API-Key": backend.apiKey };
}
