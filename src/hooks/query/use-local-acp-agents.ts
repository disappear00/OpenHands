import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import AcpService, {
  type LocalAcpAgentStatus,
} from "#/api/acp-service/acp-service.api";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { LOCAL_ACP_AGENTS_QUERY_KEYS } from "./query-keys";

export function useLocalAcpAgents() {
  const { backend } = useActiveBackend();

  return useQuery<LocalAcpAgentStatus[]>({
    queryKey: [...LOCAL_ACP_AGENTS_QUERY_KEYS.all, backend.id],
    queryFn: AcpService.scanLocalAgents,
    enabled: backend.kind === "local",
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: false,
    meta: { disableToast: true },
  });
}

export function useInstallLocalAcpAgent() {
  const queryClient = useQueryClient();
  const { backend } = useActiveBackend();

  return useMutation({
    mutationFn: AcpService.installLocalAgent,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: [...LOCAL_ACP_AGENTS_QUERY_KEYS.all, backend.id],
      });
    },
  });
}
