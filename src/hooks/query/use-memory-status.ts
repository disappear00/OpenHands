import { useQuery } from "@tanstack/react-query";
import { getMemoryServiceClient } from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "./query-keys";

export function useMemoryStatus(instanceId = "local") {
  return useQuery({
    queryKey: MEMORY_QUERY_KEYS.status(instanceId),
    queryFn: async () => {
      const sources = await getMemoryServiceClient().listSources();
      return { state: "ready" as const, sources };
    },
    enabled:
      typeof sessionStorage !== "undefined" &&
      Boolean(sessionStorage.getItem("openhands-memory-admin-token")),
    retry: false,
    meta: { disableToast: true },
  });
}
