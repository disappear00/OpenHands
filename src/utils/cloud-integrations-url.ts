import type { Backend } from "#/api/backend-registry/types";

/** Build the backend-hosted integrations page URL. */
export function cloudIntegrationsUrl(
  backend: Pick<Backend, "host">,
  orgId?: string | null,
): string {
  const orgQuery = orgId ? `?org=${encodeURIComponent(orgId)}` : "";
  return `${backend.host.replace(/\/+$/, "")}/settings/integrations${orgQuery}`;
}
