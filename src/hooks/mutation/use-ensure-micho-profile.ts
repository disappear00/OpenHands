import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { AGENT_PROFILES_QUERY_KEYS } from "#/hooks/query/query-keys";
import { ensureMichoProfile } from "#/utils/micho-profile";

export function useEnsureMichoProfile() {
  const queryClient = useQueryClient();
  const { backend, orgId } = useActiveBackend();
  return useMutation({
    mutationFn: () => ensureMichoProfile(),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: [...AGENT_PROFILES_QUERY_KEYS.all, backend.id, orgId],
      });
    },
    meta: { disableToast: true },
  });
}
