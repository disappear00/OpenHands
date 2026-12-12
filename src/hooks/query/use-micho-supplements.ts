import { useQuery } from "@tanstack/react-query";
import {
  getMemoryServiceClient,
  MEMORY_ADMIN_TOKEN_KEY,
  MEMORY_INSTANCE_ID,
} from "#/api/memory-service/memory-service.api";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { MEMORY_QUERY_KEYS } from "./query-keys";
import {
  useMemoryMichoSession,
  useMemoryCompanionSettings,
} from "./use-memory-companion";

export function useMichoSupplements(
  conversationId: string | undefined,
  enabled = true,
) {
  const { backend, orgId } = useActiveBackend();
  const binding = useMemoryMichoSession();
  const settings = useMemoryCompanionSettings();
  const permitted =
    enabled &&
    backend.kind === "local" &&
    !!conversationId &&
    !!sessionStorage.getItem(MEMORY_ADMIN_TOKEN_KEY) &&
    binding.data?.backendId === backend.id &&
    conversationId !== binding.data.conversationId &&
    settings.data?.analysisEnabled &&
    settings.data.proactiveContactEnabled &&
    settings.data.modelAnalysisEnabled &&
    settings.data.inlineCompanionEnabled;
  const query = useQuery({
    queryKey: MEMORY_QUERY_KEYS.supplements(
      MEMORY_INSTANCE_ID,
      backend.id,
      orgId,
      conversationId,
    ),
    queryFn: async () => {
      const memory = getMemoryServiceClient();
      const sources = await memory.listSources();
      const responses = await Promise.all(
        sources
          .filter(
            (source) =>
              source.config.kind === "agent_server" && source.config.enabled,
          )
          .map((source) =>
            memory.listCompanionResponses({
              sourceId: source.config.id,
              sessionId: conversationId!,
            }),
          ),
      );
      return responses
        .flat()
        .filter((response) => response.backendId === backend.id);
    },
    enabled: !!permitted,
    refetchInterval: 5000,
    retry: false,
    meta: { disableToast: true },
  });
  return {
    data: permitted && !query.isError ? query.data : [],
    isError: query.isError,
  };
}
