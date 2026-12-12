import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { MichoSessionBinding } from "@openhands/agent-memory";
import {
  getMemoryServiceClient,
  MEMORY_INSTANCE_ID,
} from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "#/hooks/query/query-keys";

export function useSetMemoryMichoSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (binding: MichoSessionBinding) =>
      getMemoryServiceClient().setMichoSession(binding),
    onSuccess: (binding) =>
      queryClient.setQueryData(
        MEMORY_QUERY_KEYS.michoSession(MEMORY_INSTANCE_ID),
        binding,
      ),
    meta: { disableToast: true },
  });
}
