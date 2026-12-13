import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  MemoryAdminClient,
  MichoPersonalityView,
} from "@openhands/agent-memory";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { getActiveBackend } from "#/api/backend-registry/active-store";
import {
  getMemoryServiceClient,
  MEMORY_INSTANCE_ID,
} from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "#/hooks/query/query-keys";

export function useSetMichoCloseness() {
  const { backend } = useActiveBackend();
  const queryClient = useQueryClient();
  const queryKey = MEMORY_QUERY_KEYS.personality(
    MEMORY_INSTANCE_ID,
    backend.id,
    backend.connectionRevision ?? 0,
  );
  return useMutation({
    mutationFn: async (
      input: Parameters<MemoryAdminClient["setMichoCloseness"]>[0],
    ) => {
      const assertBackend = () => {
        const active = getActiveBackend().backend;
        if (
          backend.kind !== "local" ||
          active.kind !== "local" ||
          active.id !== backend.id ||
          input.binding.backendId !== backend.id ||
          (active.connectionRevision ?? 0) !== (backend.connectionRevision ?? 0)
        )
          throw new Error("Micho profile backend changed.");
      };
      assertBackend();
      const state = await getMemoryServiceClient().setMichoCloseness(input);
      assertBackend();
      return state;
    },
    onSuccess: (state, input) => {
      queryClient.setQueryData<MichoPersonalityView>(queryKey, (previous) =>
        previous?.binding?.conversationId === input.binding.conversationId &&
        previous.binding.profileId === input.binding.profileId &&
        previous.binding.backendId === input.binding.backendId
          ? { ...previous, state }
          : previous,
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
    meta: { disableToast: true },
  });
}
