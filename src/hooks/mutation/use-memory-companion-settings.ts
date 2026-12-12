import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CompanionSettings } from "@openhands/agent-memory";
import {
  getMemoryServiceClient,
  MEMORY_INSTANCE_ID,
} from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "#/hooks/query/query-keys";

export function useUpdateMemoryCompanionSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: CompanionSettings) =>
      getMemoryServiceClient().setCompanionSettings(settings),
    onSuccess: (settings) => {
      queryClient.setQueryData(
        MEMORY_QUERY_KEYS.companionSettings(MEMORY_INSTANCE_ID),
        settings,
      );
    },
    meta: { disableToast: true },
  });
}
