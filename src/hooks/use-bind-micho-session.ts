import { useEffect, useRef } from "react";
import type { AppConversation } from "#/api/conversation-service/agent-server-conversation-service.types";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { useSetMemoryMichoSession } from "#/hooks/mutation/use-memory-micho-session";
import { useMichoProfile } from "#/hooks/query/use-micho-profile";
import { MEMORY_ADMIN_TOKEN_KEY } from "#/api/memory-service/memory-service.api";
import type { MichoSessionBinding } from "@openhands/agent-memory";
import { useMemoryMichoSession } from "#/hooks/query/use-memory-companion";

/** Binds only a real, already-created Micho conversation; never binds task-* IDs. */
export function getMichoSessionBinding(
  conversation: AppConversation | null | undefined,
  profileId: string | null | undefined,
  backendId: string,
  updatedAt = new Date().toISOString(),
): MichoSessionBinding | null {
  const conversationId = conversation?.id;
  if (
    !profileId ||
    !conversationId ||
    conversationId.startsWith("task-") ||
    conversation.launched_agent_profile?.agent_profile_id !== profileId
  ) {
    return null;
  }
  return { conversationId, profileId, backendId, updatedAt };
}

export function useBindMichoSession(
  conversation: AppConversation | null | undefined,
) {
  const { backend } = useActiveBackend();
  const memoryToken =
    typeof sessionStorage === "undefined"
      ? null
      : sessionStorage.getItem(MEMORY_ADMIN_TOKEN_KEY);
  const profile = useMichoProfile({ enabled: Boolean(memoryToken) });
  const bind = useSetMemoryMichoSession();
  const currentBinding = useMemoryMichoSession();
  const boundKey = useRef<string | null>(null);
  const attemptKey = useRef<string | null>(null);

  useEffect(() => {
    const token = memoryToken;
    const binding = getMichoSessionBinding(
      conversation,
      profile.data?.id,
      backend.id,
    );
    if (
      !token ||
      !binding ||
      backend.kind !== "local" ||
      !currentBinding.isSuccess ||
      (currentBinding.data &&
        (currentBinding.data.conversationId !== binding.conversationId ||
          currentBinding.data.backendId !== binding.backendId))
    ) {
      return;
    }
    const key = `${binding.backendId}:${binding.conversationId}:${binding.profileId}`;
    if (
      boundKey.current === key ||
      attemptKey.current === key ||
      bind.isPending
    )
      return;
    attemptKey.current = key;
    bind.mutate(binding, {
      onSuccess: () => {
        boundKey.current = key;
      },
      onSettled: () => {
        if (boundKey.current !== key) attemptKey.current = null;
      },
    });
  }, [
    backend.id,
    backend.kind,
    bind,
    conversation,
    currentBinding.data,
    currentBinding.isSuccess,
    memoryToken,
    profile.data?.id,
  ]);
}
