import type { AgentProfileSaveInput } from "@openhands/typescript-client";
import AgentProfilesService, {
  type AgentProfileSummary,
} from "#/api/agent-profiles-service/agent-profiles-service.api";
import ProfilesService from "#/api/profiles-service/profiles-service.api";
import {
  buildMichoPersona,
  MICHO_INTERNAL_SUFFIX,
} from "@openhands/agent-memory";

export const MICHO_PROFILE_NAME = "micho";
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

export function buildMichoProfileSaveInput(
  llmProfileRef: string,
): Extract<AgentProfileSaveInput, { agent_kind: "openhands" }> {
  if (!llmProfileRef.trim()) throw new Error("Micho requires an LLM profile.");
  return {
    agent_kind: "openhands",
    llm_profile_ref: llmProfileRef,
    agent: "CodeActAgent",
    mcp_server_refs: ["agent-memory"],
    secret_refs: [],
    integration_refs: [],
    public_skills: [],
    disabled_skills: [],
    persona: buildMichoPersona(MICHO_PERSONA),
    system_message_suffix: MICHO_SYSTEM_MESSAGE_SUFFIX,
    tools: [],
    condenser: MICHO_CONDENSER_SETTINGS,
    tool_concurrency_limit: 1,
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

export async function ensureMichoProfile(): Promise<AgentProfileSummary> {
  const [{ profiles }, llmProfiles] = await Promise.all([
    AgentProfilesService.listProfiles(),
    ProfilesService.listProfiles(),
  ]);
  const existing = findMichoProfile(profiles);
  if (existing) return existing;
  const llmProfileRef =
    llmProfiles.active_profile ?? llmProfiles.profiles[0]?.name;
  if (!llmProfileRef)
    throw new Error("Micho requires a configured LLM profile.");
  await AgentProfilesService.saveProfile(
    MICHO_PROFILE_NAME,
    buildMichoProfileSaveInput(llmProfileRef),
  );
  const refreshed = await AgentProfilesService.listProfiles();
  const created = findMichoProfile(refreshed.profiles);
  if (!created) throw new Error("Micho profile was not returned after saving.");
  return created;
}
