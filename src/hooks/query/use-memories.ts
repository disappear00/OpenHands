import { useQuery } from "@tanstack/react-query";
import type { Scope, MemoryRecord } from "@openhands/agent-memory";
import { getMemoryServiceClient } from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "./query-keys";

export function useMemories(scope: Scope, query = "", instanceId = "local") {
  return useQuery<MemoryRecord[]>({
    queryKey: MEMORY_QUERY_KEYS.memories(instanceId, scope, query),
    queryFn: () => getMemoryServiceClient().searchMemory(scope, query),
    enabled:
      typeof sessionStorage !== "undefined" &&
      Boolean(sessionStorage.getItem("openhands-memory-admin-token")),
    retry: false,
    meta: { disableToast: true },
  });
}
