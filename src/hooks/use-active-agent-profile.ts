import type { AgentKind } from "@openhands/typescript-client";
import type { AgentProfileSummary } from "#/api/agent-profiles-service/agent-profiles-service.api";
import { useAgentProfiles } from "#/hooks/query/use-agent-profiles";
import { useSettings } from "#/hooks/query/use-settings";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { useMemoryMichoIdentity } from "#/hooks/query/use-memory-companion";
import {
  getOrdinaryConversationProfileId,
  getReservedMichoProfileId,
} from "#/utils/micho-profile";

/**
 * The active profile used for ordinary conversation launches. A legacy local
 * selection of Micho falls back to a regular profile. `activate` is
 * pointer-only and never writes `settings.agent_settings`, so the active
 * profile — not the global agent settings — is the source of truth for what
 * kind of agent (OpenHands vs ACP) is in effect.
 *
 * Cached profile data survives a failed refetch; `isError` is set only when a
 * failed fetch left nothing to decide from, and `agentKind` is then
 * `undefined`. Without an active profile `agentKind` comes from the global
 * without one. A local server always keeps a profile active.
 */
export function useActiveAgentProfile(): {
  activeProfile: AgentProfileSummary | null;
  agentKind: AgentKind | undefined;
  isLoading: boolean;
  isError: boolean;
} {
  const {
    data,
    isLoading: profilesLoading,
    isError: queryError,
  } = useAgentProfiles();
  const { data: settings } = useSettings();
  const { backend } = useActiveBackend();
  const identity = useMemoryMichoIdentity();
  const isLoading =
    profilesLoading || (backend.kind === "local" && identity.isLoading);
  const reservedId =
    backend.kind === "local" && data
      ? getReservedMichoProfileId(data.profiles, identity.data, backend.id)
      : null;
  const activeId = data
    ? getOrdinaryConversationProfileId(data, reservedId)
    : null;
  const activeProfile =
    data?.profiles?.find((p) => p.id != null && p.id === activeId) ?? null;
  const isError = queryError && !data;
  const settingsKind = settings?.agent_settings?.agent_kind;
  let agentKind: AgentKind | undefined;
  if (activeProfile) agentKind = activeProfile.agent_kind;
  else if (
    !isError &&
    (isLoading || false) &&
    (settingsKind === "acp" || settingsKind === "openhands")
  )
    agentKind = settingsKind;
  return { activeProfile, agentKind, isLoading, isError };
}

export function useActiveAgentKind(): AgentKind | undefined {
  return useActiveAgentProfile().agentKind;
}
