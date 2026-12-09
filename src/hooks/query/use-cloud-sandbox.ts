import { useQuery } from "@tanstack/react-query";
import { useActiveBackend } from "#/contexts/active-backend-context";

interface LocalSandboxInfo {
  id: string;
  status: "STARTING" | "RUNNING" | "PAUSED" | "ERROR" | "MISSING";
  exposed_urls: { name: string; url: string }[] | null;
  session_api_key: string | null;
}

export const useCloudSandbox = (sandboxId: string | null | undefined) => {
  const active = useActiveBackend();

  return useQuery({
    queryKey: ["cloud", "sandbox", active.backend.id, active.orgId, sandboxId],
    queryFn: async (): Promise<LocalSandboxInfo | null> => null,
    enabled: false,
    staleTime: 1000 * 60 * 5,
    gcTime: 1000 * 60 * 15,
  });
};
