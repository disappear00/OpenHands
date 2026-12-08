import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { MemoryChange, MemoryProposal } from "@openhands/agent-memory";
import {
  getMemoryServiceClient,
  pairMemoryAdminSession,
  clearMemoryAdminSession,
} from "#/api/memory-service/memory-service.api";
import { MEMORY_QUERY_KEYS } from "../query/query-keys";

export function useMemoryActions(instanceId = "local") {
  const queryClient = useQueryClient();
  const invalidate = () =>
    queryClient.invalidateQueries({
      queryKey: MEMORY_QUERY_KEYS.root(instanceId),
    });
  return {
    pair: useMutation({
      mutationFn: pairMemoryAdminSession,
      onSuccess: invalidate,
    }),
    confirmOrChange: useMutation({
      mutationFn: ({ id, change }: { id: string; change: MemoryChange }) =>
        getMemoryServiceClient().changeMemory(id, change),
      onSuccess: invalidate,
    }),
    forget: useMutation({
      mutationFn: ({ id, revision }: { id: string; revision: string }) =>
        getMemoryServiceClient().forgetMemory(id, revision),
      onSuccess: invalidate,
    }),
    logout() {
      clearMemoryAdminSession();
      queryClient.cancelQueries({
        queryKey: MEMORY_QUERY_KEYS.root(instanceId),
      });
      queryClient.removeQueries({
        queryKey: MEMORY_QUERY_KEYS.root(instanceId),
      });
    },
    propose: useMutation({
      mutationFn: (proposal: MemoryProposal) =>
        getMemoryServiceClient().proposeMemory(proposal),
      onSuccess: invalidate,
    }),
  };
}
