import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { CareFeedback, CareIntent } from "@openhands/agent-memory";
import {
  getMemoryServiceClient,
  MEMORY_INSTANCE_ID,
} from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "#/hooks/query/query-keys";

export function useMemoryCareFeedback() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      intentId,
      feedback,
      expectedStatus,
    }: {
      intentId: string;
      feedback: CareFeedback;
      expectedStatus?: CareIntent["status"];
    }) =>
      getMemoryServiceClient().provideCareFeedback(
        intentId,
        feedback,
        expectedStatus,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: MEMORY_QUERY_KEYS.careIntents(MEMORY_INSTANCE_ID),
      });
      void queryClient.invalidateQueries({
        queryKey: MEMORY_QUERY_KEYS.emotionObservations(MEMORY_INSTANCE_ID),
      });
    },
    meta: { disableToast: true },
  });
}
