import { useQuery } from "@tanstack/react-query";
import { useActiveBackend } from "#/contexts/active-backend-context";
import {
  getMemoryServiceClient,
  MEMORY_ADMIN_TOKEN_KEY,
  MEMORY_INSTANCE_ID,
} from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "./query-keys";

export function useMichoPersonality() {
  const { backend } = useActiveBackend();
  const enabled =
    backend.kind === "local" &&
    typeof sessionStorage !== "undefined" &&
    !!sessionStorage.getItem(MEMORY_ADMIN_TOKEN_KEY);
  const query = useQuery({
    queryKey: MEMORY_QUERY_KEYS.personality(
      MEMORY_INSTANCE_ID,
      backend.id,
      backend.connectionRevision ?? 0,
    ),
    queryFn: () => getMemoryServiceClient().getMichoPersonality(),
    enabled,
    retry: false,
    refetchInterval: 5000,
    meta: { disableToast: true },
  });
  return {
    isError: query.isError,
    isLoading: query.isLoading,
    data:
      enabled &&
      !query.isError &&
      (!query.data?.binding || query.data.binding.backendId === backend.id)
        ? query.data
        : undefined,
  };
}
