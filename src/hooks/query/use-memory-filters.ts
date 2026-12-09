import { useQuery } from "@tanstack/react-query";
import { getMemoryServiceClient } from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "./query-keys";

export function useMemoryFilters(instanceId = "local") {
  return useQuery({
    queryKey: MEMORY_QUERY_KEYS.filters(instanceId),
    queryFn: () => getMemoryServiceClient().listConversationFilters(),
    enabled:
      typeof sessionStorage !== "undefined" &&
      Boolean(sessionStorage.getItem("openhands-memory-admin-token")),
    retry: false,
    meta: { disableToast: true },
  });
}
