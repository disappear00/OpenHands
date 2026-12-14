import { useMutation } from "@tanstack/react-query";
import AgentProfilesService from "#/api/agent-profiles-service/agent-profiles-service.api";
import { getActiveBackend } from "#/api/backend-registry/active-store";
import { getManagedMemoryRuntimeConfig } from "#/api/memory-service/memory-service.api";
import { getAgentServerWorkingDir } from "#/api/agent-server-config";
import { useActiveBackend } from "#/contexts/active-backend-context";
import {
  useCreateConversation,
  type CreateConversationVariables,
} from "./use-create-conversation";
import { getSettingsQueryFn } from "#/hooks/query/use-settings";
import { findMichoProfile } from "#/utils/micho-profile";
import { ensureMichoIdentity } from "#/api/memory-service/micho-identity.api";
import { assertActiveEnvironment } from "#/utils/assert-active-environment";

/** Each explicit new-chat action creates an ordinary Micho profile session. */
export function useOpenMicho() {
  const environment = useActiveBackend();
  const { backend } = environment;
  const create = useCreateConversation({ disableToast: true });
  return useMutation({
    mutationFn: async (
      options?: Pick<CreateConversationVariables, "workingDir" | "repository">,
    ) => {
      const checkBackend = () => {
        assertActiveEnvironment(environment);
        if (
          backend.kind !== "local" ||
          getActiveBackend().backend.id !== backend.id
        )
          throw new Error("Micho backend changed.");
      };
      checkBackend();
      const { profile: summary } = await ensureMichoIdentity();
      const settings = await getSettingsQueryFn();
      if (!settings.mcp_config?.["agent-memory"])
        throw new Error("Micho requires the configured Memory MCP.");
      const catalog = await AgentProfilesService.listProfiles();
      const current = findMichoProfile(catalog.profiles, summary.id);
      if (!current?.id) throw new Error("Micho profile changed.");
      checkBackend();
      // No initial user message: only the user's direct chat belongs in this transcript.
      const result = await create.mutateAsync({
        agentProfileId: current.id,
        repository: options?.repository,
        workingDir:
          options?.workingDir ??
          getManagedMemoryRuntimeConfig()?.VITE_WORKING_DIR ??
          getAgentServerWorkingDir(),
      });
      checkBackend();
      return result.conversation_id;
    },
    meta: { disableToast: true },
  });
}
