import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { AGENT_PROFILES_QUERY_KEYS } from "#/hooks/query/query-keys";
import { ensureMichoIdentity } from "#/api/memory-service/micho-identity.api";
import { assertActiveEnvironment } from "#/utils/assert-active-environment";

export function useEnsureMichoProfile() {
  const queryClient = useQueryClient();
  const environment = useActiveBackend();
  const { backend, orgId } = environment;
  return useMutation({
    mutationFn: async () => {
      assertActiveEnvironment(environment);
      const result = await ensureMichoIdentity();
      assertActiveEnvironment(environment);
      return result.profile;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: [...AGENT_PROFILES_QUERY_KEYS.all, backend.id, orgId],
      });
    },
    meta: { disableToast: true },
  });
}
