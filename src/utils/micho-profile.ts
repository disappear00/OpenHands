import type { AgentProfileSaveInput } from "@openhands/typescript-client";
import AgentProfilesService, {
  WELL_KNOWN_DEFAULT_AGENT_PROFILE_NAME,
  type AgentProfileListResponse,
  type AgentProfileSummary,
} from "#/api/agent-profiles-service/agent-profiles-service.api";
import ProfilesService from "#/api/profiles-service/profiles-service.api";
import {
  buildMichoPersona,
  MICHO_INTERNAL_SUFFIX,
  MICHO_AGENT_NAME,
  type MichoIdentity,
} from "@openhands/agent-memory";
import { mergeAgentProfileSaveInput } from "#/components/features/settings/agent-profiles/merge-agent-profile-save-input";

export const MICHO_PROFILE_NAME = MICHO_AGENT_NAME;
export { MICHO_AVATAR_PATH } from "#/constants/micho";

export const MICHO_PERSONA =
  "你叫米粥（Micho），温柔、克制，带一点俏皮。先倾听，不急着说教。尊重用户拒绝聊天、暂时安静或纠正你的判断。";
export const MICHO_SYSTEM_MESSAGE_SUFFIX = MICHO_INTERNAL_SUFFIX;

export const MICHO_CONDENSER_SETTINGS = {
  condenser_kind: "llm_summarizing",
  enabled: true,
  max_size: 80,
  max_tokens: 12000,
  keep_first: 0,
} as const;

type OpenHandsProfileInput = Extract<
  AgentProfileSaveInput,
  { agent_kind: "openhands" }
>;
type ChatCapabilities = Pick<
  OpenHandsProfileInput,
  "tools" | "public_skills" | "disabled_skills" | "tool_concurrency_limit"
>;
const capabilitiesOf = (profile: ChatCapabilities): ChatCapabilities => ({
  tools: profile.tools ?? null,
  public_skills: profile.public_skills ?? null,
  disabled_skills: profile.disabled_skills ?? [],
  tool_concurrency_limit: profile.tool_concurrency_limit ?? 1,
});

export function buildMichoProfileSaveInput(
  llmProfileRef: string,
  capabilities: ChatCapabilities = {},
): Extract<AgentProfileSaveInput, { agent_kind: "openhands" }> {
  if (!llmProfileRef.trim()) throw new Error("Micho requires an LLM profile.");
  return {
    agent_kind: "openhands",
    llm_profile_ref: llmProfileRef,
    agent: "CodeActAgent",
    mcp_server_refs: ["agent-memory"],
    secret_refs: [],
    integration_refs: [],
    ...capabilitiesOf(capabilities),
    persona: buildMichoPersona(MICHO_PERSONA),
    system_message_suffix: MICHO_SYSTEM_MESSAGE_SUFFIX,
    condenser: MICHO_CONDENSER_SETTINGS,
  };
}

export function findMichoProfile(
  profiles: AgentProfileSummary[],
  stableId?: string | null,
): AgentProfileSummary | null {
  return (
    profiles.find((profile) =>
      stableId ? profile.id === stableId : profile.name === MICHO_PROFILE_NAME,
    ) ?? null
  );
}

export function getOrdinaryConversationProfileId(
  catalog: AgentProfileListResponse,
  michoProfileId: string | null | undefined,
): string | null {
  const activeId = catalog.active_agent_profile_id;
  if (!activeId || activeId !== michoProfileId) return activeId ?? null;
  return (
    catalog.profiles.find(
      (profile) =>
        profile.id !== michoProfileId &&
        profile.name === WELL_KNOWN_DEFAULT_AGENT_PROFILE_NAME,
    )?.id ??
    catalog.profiles.find(
      (profile) => profile.id && profile.id !== michoProfileId,
    )?.id ??
    null
  );
}

export function getReservedMichoProfileId(
  profiles: AgentProfileSummary[],
  identity: MichoIdentity | null | undefined,
  backendId: string,
): string | null {
  const stableId =
    identity &&
    (identity.backendId === null || identity.backendId === backendId)
      ? identity.profileId
      : null;
  return findMichoProfile(profiles, stableId)?.id ?? null;
}

export async function ensureMichoProfile(
  stableId?: string,
): Promise<AgentProfileSummary> {
  const { profiles } = await AgentProfilesService.listProfiles();
  const existing = findMichoProfile(profiles, stableId);
  if (stableId && !existing)
    throw new Error("Bound Micho profile was not found.");
  const { profile: defaults } = await AgentProfilesService.getProfile(
    WELL_KNOWN_DEFAULT_AGENT_PROFILE_NAME,
  );
  if (defaults.agent_kind !== "openhands")
    throw new Error("Micho requires an OpenHands default profile.");
  const capabilities = capabilitiesOf(defaults);
  if (existing) {
    const { profile } = await AgentProfilesService.getProfile(existing.name);
    if (profile.agent_kind !== "openhands" || profile.id !== existing.id)
      throw new Error("Micho profile changed.");
    const suffix = profile.system_message_suffix ?? "";
    const systemMessageSuffix = suffix.includes(MICHO_INTERNAL_SUFFIX)
      ? suffix
      : [suffix, MICHO_INTERNAL_SUFFIX].filter(Boolean).join("\n");
    const mcpServerRefs =
      profile.mcp_server_refs == null
        ? null
        : [...new Set([...profile.mcp_server_refs, "agent-memory"])];
    if (
      JSON.stringify(capabilitiesOf(profile)) !==
        JSON.stringify(capabilities) ||
      systemMessageSuffix !== suffix ||
      JSON.stringify(mcpServerRefs) !==
        JSON.stringify(profile.mcp_server_refs ?? null)
    ) {
      await AgentProfilesService.saveProfile(
        existing.name,
        mergeAgentProfileSaveInput(profile, {
          agent_kind: "openhands",
          ...capabilities,
          system_message_suffix: systemMessageSuffix,
          mcp_server_refs: mcpServerRefs,
        }),
      );
    }
    return existing;
  }
  const llmProfiles = await ProfilesService.listProfiles();
  const llmProfileRef =
    llmProfiles.active_profile ?? llmProfiles.profiles[0]?.name;
  if (!llmProfileRef)
    throw new Error("Micho requires a configured LLM profile.");
  await AgentProfilesService.saveProfile(
    MICHO_PROFILE_NAME,
    buildMichoProfileSaveInput(llmProfileRef, capabilities),
  );
  const refreshed = await AgentProfilesService.listProfiles();
  const created = findMichoProfile(refreshed.profiles);
  if (!created) throw new Error("Micho profile was not returned after saving.");
  return created;
}
