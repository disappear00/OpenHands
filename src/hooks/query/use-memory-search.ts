import { useQuery } from "@tanstack/react-query";
import type { SearchInput } from "@openhands/agent-memory";
import { getMemoryServiceClient } from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "./query-keys";

export function useMemorySearch(input: SearchInput, instanceId = "local") {
  return useQuery({
    queryKey: MEMORY_QUERY_KEYS.search(instanceId, input),
    queryFn: () => getMemoryServiceClient().searchConversations(input),
    enabled:
      Boolean(input) &&
      typeof sessionStorage !== "undefined" &&
      Boolean(sessionStorage.getItem("openhands-memory-admin-token")),
    retry: false,
    meta: { disableToast: true },
  });
}
