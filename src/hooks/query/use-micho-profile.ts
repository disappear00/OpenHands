import { useQuery } from "@tanstack/react-query";
import AgentProfilesService from "#/api/agent-profiles-service/agent-profiles-service.api";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { AGENT_PROFILES_QUERY_KEYS } from "#/hooks/query/query-keys";
import { findMichoProfile, MICHO_PROFILE_NAME } from "#/utils/micho-profile";
import { useMemoryMichoIdentity } from "./use-memory-companion";

export function useMichoProfile(options: { enabled?: boolean } = {}) {
  const { backend, orgId } = useActiveBackend();
  const binding = useMemoryMichoIdentity();
  const stableId =
    binding.data &&
    (binding.data.backendId === null || binding.data.backendId === backend.id)
      ? binding.data.profileId
      : null;
  return useQuery({
    queryKey: [
      ...AGENT_PROFILES_QUERY_KEYS.all,
      backend.id,
      orgId,
      "micho",
      stableId,
    ],
    queryFn: async () => {
      const result = await AgentProfilesService.listProfiles();
      return findMichoProfile(result.profiles, stableId);
    },
    enabled: (options.enabled ?? true) && !binding.isLoading,
    retry: false,
    meta: { disableToast: true },
  });
}

export function useMichoProfileDetail() {
  const { backend, orgId } = useActiveBackend();
  const summary = useMichoProfile({ enabled: backend.kind === "local" });
  const name = summary.data?.name ?? MICHO_PROFILE_NAME;
  return useQuery({
    queryKey: [
      ...AGENT_PROFILES_QUERY_KEYS.detail(backend.id, orgId, name),
      backend.connectionRevision ?? 0,
    ],
    queryFn: () => AgentProfilesService.getProfile(name),
    enabled: backend.kind === "local" && summary.isSuccess && !!summary.data,
    retry: false,
    meta: { disableToast: true },
  });
}
