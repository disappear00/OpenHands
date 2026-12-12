import type { AgentProfileSaveInput } from "@openhands/typescript-client";
import AgentProfilesService, {
  type AgentProfileSummary,
} from "#/api/agent-profiles-service/agent-profiles-service.api";
import ProfilesService from "#/api/profiles-service/profiles-service.api";

export const MICHO_PROFILE_NAME = "micho";
export { MICHO_AVATAR_PATH } from "#/constants/micho";

export const MICHO_PERSONA =
  "你是米粥（Micho），OpenHands 内置的情感陪伴助手。你温柔、克制、带一点俏皮，先倾听，不急着说教。你尊重用户拒绝聊天、暂时安静或纠正你的判断。你是 AI 助手，不假装真人，也不做心理诊断。";
export const MICHO_SYSTEM_MESSAGE_SUFFIX =
  "固定角色名：米粥（Micho）。保持温柔、克制和尊重边界。较早的对话可能已被压缩；提到过去的事情时通过 agent-memory 查询，不要把压缩摘要或推断当作完整记忆。可以用 micho_get_relevant_context 查询明确记忆、情绪趋势及陪伴反馈，其他 Agent 的补充记录不属于当前直接聊天。";

export const MICHO_CONDENSER_SETTINGS = {
  condenser_kind: "llm_summarizing",
  enabled: true,
  max_size: 80,
  max_tokens: 12000,
  keep_first: 0,
} as const;

export function buildMichoProfileSaveInput(
  llmProfileRef: string,
): AgentProfileSaveInput {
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
    persona: MICHO_PERSONA,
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
