import { useQuery } from "@tanstack/react-query";
import AgentProfilesService from "#/api/agent-profiles-service/agent-profiles-service.api";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { AGENT_PROFILES_QUERY_KEYS } from "#/hooks/query/query-keys";
import { findMichoProfile, MICHO_PROFILE_NAME } from "#/utils/micho-profile";

export function useMichoProfile(options: { enabled?: boolean } = {}) {
  const { backend, orgId } = useActiveBackend();
  return useQuery({
    queryKey: [...AGENT_PROFILES_QUERY_KEYS.all, backend.id, orgId, "micho"],
    queryFn: async () => {
      const result = await AgentProfilesService.listProfiles();
      return findMichoProfile(result.profiles);
    },
    enabled: options.enabled ?? true,
    retry: false,
    meta: { disableToast: true },
  });
}

export function useMichoProfileDetail() {
  const { backend, orgId } = useActiveBackend();
  return useQuery({
    queryKey: [
      ...AGENT_PROFILES_QUERY_KEYS.detail(
        backend.id,
        orgId,
        MICHO_PROFILE_NAME,
      ),
      backend.connectionRevision ?? 0,
    ],
    queryFn: () => AgentProfilesService.getProfile(MICHO_PROFILE_NAME),
    enabled: backend.kind === "local",
    retry: false,
    meta: { disableToast: true },
  });
}
