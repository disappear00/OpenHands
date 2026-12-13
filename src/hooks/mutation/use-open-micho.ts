import { useMutation } from "@tanstack/react-query";
import { ConversationClient } from "@openhands/typescript-client/clients";
import AgentProfilesService from "#/api/agent-profiles-service/agent-profiles-service.api";
import { getAgentServerClientOptions } from "#/api/agent-server-client-options";
import { getActiveBackend } from "#/api/backend-registry/active-store";
import {
  getMemoryServiceClient,
  getManagedMemoryRuntimeConfig,
} from "#/api/memory-service/memory-service.api";
import { getAgentServerWorkingDir } from "#/api/agent-server-config";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { useCreateConversation } from "./use-create-conversation";
import { getSettingsQueryFn } from "#/hooks/query/use-settings";
import {
  ensureMichoProfile,
  MICHO_CONDENSER_SETTINGS,
  findMichoProfile,
} from "#/utils/micho-profile";
import { mergeAgentProfileSaveInput } from "#/components/features/settings/agent-profiles/merge-agent-profile-save-input";
import { synchronizeMichoConversationCapabilities } from "#/api/memory-service/micho-capabilities.api";
import {
  buildMichoPersona,
  MICHO_INTERNAL_SUFFIX,
} from "@openhands/agent-memory";

/** The Memory binding, not browser state, owns the persistent direct-chat destination. */
export function useOpenMicho() {
  const { backend } = useActiveBackend();
  const create = useCreateConversation({ disableToast: true });
  return useMutation({
    mutationFn: async () => {
      const checkBackend = () => {
        if (
          backend.kind !== "local" ||
          getActiveBackend().backend.id !== backend.id
        )
          throw new Error("Micho backend changed.");
      };
      checkBackend();
      const memory = getMemoryServiceClient();
      const binding = await memory.getMichoSession();
      checkBackend();
      if (binding) {
        if (binding.backendId !== backend.id)
          throw new Error("Micho is bound to another backend.");
        const conversation = await new ConversationClient(
          getAgentServerClientOptions(),
        ).getConversation(binding.conversationId);
        checkBackend();
        if (
          conversation.launched_agent_profile?.agent_profile_id !==
          binding.profileId
        )
          throw new Error("Bound Micho conversation profile changed.");
        const profile = await ensureMichoProfile(binding.profileId);
        checkBackend();
        await synchronizeMichoConversationCapabilities(
          binding.conversationId,
          binding.profileId,
          profile.name,
          checkBackend,
        );
        const current = await memory.getMichoSession();
        checkBackend();
        if (
          current?.conversationId !== binding.conversationId ||
          current.profileId !== binding.profileId ||
          current.backendId !== binding.backendId
        )
          throw new Error("Micho binding changed during tool recovery.");
        return binding.conversationId;
      }
      const settings = await getSettingsQueryFn();
      if (!settings.mcp_config?.["agent-memory"])
        throw new Error("Micho requires the configured Memory MCP.");
      const summary = await ensureMichoProfile();
      const catalog = await AgentProfilesService.listProfiles();
      const current = findMichoProfile(catalog.profiles, summary.id);
      if (!current?.id) throw new Error("Micho profile changed.");
      const { profile } = await AgentProfilesService.getProfile(current.name);
      checkBackend();
      if (profile.agent_kind !== "openhands" || profile.id !== current.id)
        throw new Error("Micho profile changed.");
      await AgentProfilesService.saveProfile(
        current.name,
        mergeAgentProfileSaveInput(profile, {
          agent_kind: "openhands",
          persona: buildMichoPersona(profile.persona ?? ""),
          system_message_suffix: MICHO_INTERNAL_SUFFIX,
          condenser: MICHO_CONDENSER_SETTINGS,
          mcp_server_refs:
            profile.mcp_server_refs === null
              ? null
              : [...new Set([...profile.mcp_server_refs, "agent-memory"])],
        }),
      );
      checkBackend();
      // No initial user message: only the user's direct chat belongs in this transcript.
      const result = await create.mutateAsync({
        agentProfileId: current.id,
        workingDir:
          getManagedMemoryRuntimeConfig()?.VITE_WORKING_DIR ??
          getAgentServerWorkingDir(),
      });
      return result.conversation_id;
    },
    meta: { disableToast: true },
  });
}
