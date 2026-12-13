import { useEffect, useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import type { AppConversation } from "#/api/conversation-service/agent-server-conversation-service.types";
import { useMichoProfile } from "#/hooks/query/use-micho-profile";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { MEMORY_ADMIN_TOKEN_KEY } from "#/api/memory-service/memory-service.api";
import { ensureMichoIdentity } from "#/api/memory-service/micho-identity.api";
import { synchronizeMichoConversationCapabilities } from "#/api/memory-service/micho-capabilities.api";
import AgentProfilesService from "#/api/agent-profiles-service/agent-profiles-service.api";
import {
  ConversationClient,
  ServerClient,
} from "@openhands/typescript-client/clients";
import { getAgentServerClientOptions } from "#/api/agent-server-client-options";

const PERSONA_UPDATE_CAPABILITY = "conversation_persona_updates_v1";
const PERSONA_UPDATE_KIND = "PersonaUpdate";

/** Any real Micho conversation can restore capabilities; none replaces a main chat. */
export function useMichoConversation(
  conversation: AppConversation | null | undefined,
) {
  const { backend } = useActiveBackend();
  const enabled =
    backend.kind === "local" &&
    !!sessionStorage.getItem(MEMORY_ADMIN_TOKEN_KEY);
  const profile = useMichoProfile({ enabled });
  const attempted = useRef<string | null>(null);
  const { mutate } = useMutation({
    mutationFn: async (id: string) => {
      const {
        identity,
        profile: current,
        checkOwner,
      } = await ensureMichoIdentity();
      if (
        identity.profileId !==
        conversation?.launched_agent_profile?.agent_profile_id
      )
        throw new Error("Micho conversation profile changed.");
      await synchronizeMichoConversationCapabilities(
        id,
        identity.profileId,
        current.name,
        checkOwner,
      );
      const { profile: settings } = await AgentProfilesService.getProfile(
        current.name,
      );
      checkOwner();
      if (
        settings.agent_kind !== "openhands" ||
        settings.id !== identity.profileId
      )
        throw new Error("Micho profile changed.");
      const conversations = new ConversationClient(
        getAgentServerClientOptions(),
      );
      const original = await conversations.getConversation(id);
      checkOwner();
      if (
        original.launched_agent_profile?.agent_profile_id !== identity.profileId
      )
        throw new Error("Micho conversation profile changed.");
      if (
        ((original.agent as { persona?: string | null }).persona ?? null) !==
        (settings.persona ?? null)
      ) {
        const server = await new ServerClient(
          getAgentServerClientOptions(),
        ).getServerInfo();
        checkOwner();
        if (!server.capabilities?.includes(PERSONA_UPDATE_CAPABILITY))
          throw new Error(
            "Micho persona updates require Agent Server support.",
          );
        await conversations.sendEvent(
          id,
          { kind: PERSONA_UPDATE_KIND, persona: settings.persona ?? null },
          { run: false },
        );
        checkOwner();
        const updated = await conversations.getConversation(id);
        checkOwner();
        if (
          updated.launched_agent_profile?.agent_profile_id !==
            identity.profileId ||
          ((updated.agent as { persona?: string | null }).persona ?? null) !==
            (settings.persona ?? null)
        )
          throw new Error("Micho persona update was not applied.");
      }
    },
  });
  useEffect(() => {
    if (
      !enabled ||
      !conversation?.id ||
      conversation.id.startsWith("task-") ||
      !profile.data?.id ||
      conversation.launched_agent_profile?.agent_profile_id !== profile.data.id
    )
      return;
    const key = `${backend.id}:${backend.connectionRevision ?? 0}:${conversation.id}:${profile.data.id}`;
    if (attempted.current === key) return;
    attempted.current = key;
    mutate(conversation.id);
  }, [
    enabled,
    backend.id,
    backend.connectionRevision,
    conversation,
    profile.data?.id,
    mutate,
  ]);
}
