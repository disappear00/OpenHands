import { useMutation } from "@tanstack/react-query";
import type { MichoSessionBinding } from "@openhands/agent-memory";
import { getMemoryServiceClient } from "#/api/memory-service/memory-service.api";

export function useSetMemoryMichoSession() {
  return useMutation({
    mutationFn: (binding: MichoSessionBinding) =>
      getMemoryServiceClient().setMichoSession(binding),
    meta: { disableToast: true },
  });
}
