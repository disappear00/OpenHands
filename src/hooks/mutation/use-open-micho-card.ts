import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ensureMichoIdentity } from "#/api/memory-service/micho-identity.api";
import {
  getMemoryServiceClient,
  MEMORY_INSTANCE_ID,
} from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "#/hooks/query/query-keys";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { assertActiveEnvironment } from "#/utils/assert-active-environment";

export function useOpenMichoCard() {
  const queryClient = useQueryClient();
  const environment = useActiveBackend();
  return useMutation({
    mutationFn: async (id: string) => {
      assertActiveEnvironment(environment);
      const { identity, checkOwner } = await ensureMichoIdentity();
      assertActiveEnvironment(environment);
      const result = await getMemoryServiceClient().openMichoCardChat(
        id,
        identity,
      );
      checkOwner();
      assertActiveEnvironment(environment);
      return result.conversationId;
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: MEMORY_QUERY_KEYS.root(MEMORY_INSTANCE_ID),
      });
      void queryClient.invalidateQueries({
        queryKey: ["user", "conversations"],
      });
    },
    meta: { disableToast: true },
  });
}
