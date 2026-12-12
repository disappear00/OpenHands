import { useMutation, useQueryClient } from "@tanstack/react-query";
import AgentProfilesService from "#/api/agent-profiles-service/agent-profiles-service.api";
import { getActiveBackend } from "#/api/backend-registry/active-store";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { AGENT_PROFILES_QUERY_KEYS } from "#/hooks/query/query-keys";
import { mergeAgentProfileSaveInput } from "#/components/features/settings/agent-profiles/merge-agent-profile-save-input";

export interface MichoPersonaDraft {
  persona: string;
  systemMessageSuffix: string;
}

export function useSaveMichoPersona() {
  const queryClient = useQueryClient();
  const { backend, orgId } = useActiveBackend();
  const assertBackend = () => {
    const active = getActiveBackend();
    if (
      backend.kind !== "local" ||
      active.backend.kind !== "local" ||
      active.backend.id !== backend.id ||
      active.orgId !== orgId ||
      (active.backend.connectionRevision ?? 0) !==
        (backend.connectionRevision ?? 0)
    ) {
      throw new Error("Micho profile backend changed.");
    }
  };

  return useMutation({
    mutationFn: async ({
      profileId,
      persona,
      systemMessageSuffix,
    }: MichoPersonaDraft & { profileId: string }) => {
      if (!persona.trim()) throw new Error("Micho persona must not be empty.");
      assertBackend();
      const catalog = await AgentProfilesService.listProfiles();
      assertBackend();
      const name = catalog.profiles.find((item) => item.id === profileId)?.name;
      if (!name) throw new Error("Micho profile identity changed.");
      // Save is a whole-profile overwrite: re-read first to preserve unrelated edits.
      const { profile } = await AgentProfilesService.getProfile(name);
      assertBackend();
      if (profile.id !== profileId || profile.agent_kind !== "openhands") {
        throw new Error("Micho profile identity changed.");
      }
      return AgentProfilesService.saveProfile(
        name,
        mergeAgentProfileSaveInput(profile, {
          agent_kind: "openhands",
          persona,
          system_message_suffix: systemMessageSuffix || null,
        }),
      );
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: [...AGENT_PROFILES_QUERY_KEYS.all, backend.id, orgId],
      });
    },
    meta: { disableToast: true },
  });
}
