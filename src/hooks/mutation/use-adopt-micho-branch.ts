import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { MichoSessionBinding } from "@openhands/agent-memory";
import { getActiveBackend } from "#/api/backend-registry/active-store";
import { adoptMichoBranch } from "#/api/memory-service/micho-branch.api";
import { MEMORY_INSTANCE_ID } from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "#/hooks/query/query-keys";

export function useAdoptMichoBranch() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      from,
      conversationId,
    }: {
      from: MichoSessionBinding;
      conversationId: string;
    }) => adoptMichoBranch({ from, conversationId, owner: getActiveBackend() }),
    onSuccess: async (binding) => {
      client.setQueryData(
        MEMORY_QUERY_KEYS.michoSession(MEMORY_INSTANCE_ID),
        binding,
      );
      await client.invalidateQueries({
        queryKey: MEMORY_QUERY_KEYS.root(MEMORY_INSTANCE_ID),
      });
    },
    meta: { disableToast: true },
  });
}
