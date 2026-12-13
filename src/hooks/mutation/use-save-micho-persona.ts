import { useMutation, useQueryClient } from "@tanstack/react-query";
import AgentProfilesService from "#/api/agent-profiles-service/agent-profiles-service.api";
import {
  ConversationClient,
  ServerClient,
} from "@openhands/typescript-client/clients";
import { getAgentServerClientOptions } from "#/api/agent-server-client-options";
import { getLastConversationId } from "#/api/backend-registry/last-conversation-store";
import {
  getMemoryServiceClient,
  MEMORY_ADMIN_TOKEN_KEY,
} from "#/api/memory-service/memory-service.api";
import { getActiveBackend } from "#/api/backend-registry/active-store";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { AGENT_PROFILES_QUERY_KEYS } from "#/hooks/query/query-keys";
import { mergeAgentProfileSaveInput } from "#/components/features/settings/agent-profiles/merge-agent-profile-save-input";
import {
  buildMichoPersona,
  MICHO_INTERNAL_SUFFIX,
} from "@openhands/agent-memory";

export interface MichoPersonaDraft {
  persona: string;
}

const PERSONA_UPDATE_CAPABILITY = "conversation_persona_updates_v1";
const PERSONA_UPDATE_KIND = "PersonaUpdate";

export class MichoPersonaApplyError extends Error {
  constructor(cause: unknown) {
    super("Micho persona is saved but was not applied to existing chats.", {
      cause,
    });
  }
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
      applySavedOnly = false,
    }: MichoPersonaDraft & { profileId: string; applySavedOnly?: boolean }) => {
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
      const encoded = applySavedOnly
        ? profile.persona
        : buildMichoPersona(persona);
      if (!encoded?.trim()) throw new Error("Micho persona must not be empty.");
      const saved =
        applySavedOnly ||
        (profile.persona === encoded &&
          profile.system_message_suffix === MICHO_INTERNAL_SUFFIX)
          ? undefined
          : await AgentProfilesService.saveProfile(
              name,
              mergeAgentProfileSaveInput(profile, {
                agent_kind: "openhands",
                persona: encoded,
                system_message_suffix: MICHO_INTERNAL_SUFFIX,
              }),
            );
      try {
        assertBackend();
        const memory = sessionStorage.getItem(MEMORY_ADMIN_TOKEN_KEY)
          ? getMemoryServiceClient()
          : null;
        const binding = memory ? await memory.getMichoSession() : null;
        assertBackend();
        const boundId =
          binding?.backendId === backend.id && binding.profileId === profileId
            ? binding.conversationId
            : null;
        const lastId = getLastConversationId(backend.id, orgId ?? null);
        const options = getAgentServerClientOptions();
        const conversations = new ConversationClient(options);
        const targets: string[] = [];
        for (const id of new Set(
          [boundId, lastId].filter(
            (value): value is string => !!value && !value.startsWith("task-"),
          ),
        )) {
          try {
            const conversation = await conversations.getConversation(id);
            assertBackend();
            if (
              conversation.launched_agent_profile?.agent_profile_id ===
              profileId
            )
              targets.push(id);
            else if (id === boundId)
              throw new Error("Bound Micho profile changed.");
          } catch (error) {
            if (id === boundId || (error as { status?: number }).status !== 404)
              throw error;
            assertBackend();
          }
        }
        if (targets.length) {
          const info = await new ServerClient(options).getServerInfo();
          assertBackend();
          if (!info.capabilities?.includes(PERSONA_UPDATE_CAPABILITY))
            throw new Error(
              "Micho persona updates require Agent Server support.",
            );
          for (const id of targets) {
            assertBackend();
            // The published client's message transport accepts this SDK-defined
            // command; it neither appends a user turn nor runs the agent.
            await conversations.sendEvent(
              id,
              { kind: PERSONA_UPDATE_KIND, persona: encoded },
              { run: false },
            );
            assertBackend();
            const updated = await conversations.getConversation(id);
            assertBackend();
            if ((updated.agent as { persona?: unknown }).persona !== encoded)
              throw new Error("Micho persona was not applied.");
          }
          const latest = memory ? await memory.getMichoSession() : null;
          assertBackend();
          if (
            latest?.conversationId !== binding?.conversationId ||
            latest?.backendId !== binding?.backendId ||
            latest?.profileId !== binding?.profileId
          )
            throw new Error("Micho binding changed during persona update.");
        }
        return saved;
      } catch (error) {
        throw new MichoPersonaApplyError(error);
      }
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: [...AGENT_PROFILES_QUERY_KEYS.all, backend.id, orgId],
      });
    },
    onError: async (error) => {
      if (error instanceof MichoPersonaApplyError) {
        await queryClient.invalidateQueries({
          queryKey: [...AGENT_PROFILES_QUERY_KEYS.all, backend.id, orgId],
        });
      }
    },
    meta: { disableToast: true },
  });
}
