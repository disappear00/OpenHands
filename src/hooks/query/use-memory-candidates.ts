import { useQuery } from "@tanstack/react-query";
import { getMemoryServiceClient } from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "./query-keys";

export function useMemoryCandidates(instanceId = "local") {
  return useQuery({
    queryKey: MEMORY_QUERY_KEYS.memories(
      instanceId,
      { status: "candidate" },
      "",
    ),
    queryFn: () =>
      getMemoryServiceClient().listMemories({ kind: "personal" }, "candidate"),
    enabled:
      typeof sessionStorage !== "undefined" &&
      Boolean(sessionStorage.getItem("openhands-memory-admin-token")),
    retry: false,
    meta: { disableToast: true },
  });
}
