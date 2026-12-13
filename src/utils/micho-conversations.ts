import type { AppConversation } from "#/api/conversation-service/agent-server-conversation-service.types";
import { MICHO_EXECUTION_TAG } from "@openhands/agent-memory";

/** Classify by the launched profile, never a title or a currently selected chat. */
export function isMichoConversation(
  conversation: AppConversation,
  profileId: string | null | undefined,
) {
  return (
    !!profileId &&
    conversation.launched_agent_profile?.agent_profile_id === profileId &&
    !conversation.tags?.[MICHO_EXECUTION_TAG]
  );
}
