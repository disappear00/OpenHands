import {
  AgentProfilesClient,
  ConversationClient,
  ServerClient,
} from "@openhands/typescript-client/clients";
import { getAgentServerClientOptions } from "../agent-server-client-options";

const CAPABILITY_UPDATE_SUPPORT = "conversation_capability_updates_v1";
const CAPABILITY_UPDATE_KIND = "AgentCapabilitiesUpdate";
// Published older diagnostics include this built-in in settings.tools while the
// agent exposes it through include_default_tools, not agent.tools.
const SWITCH_TOOL_NAME = "switch_llm";
const SWITCH_TOOL_CLASS = "SwitchLLMTool";

function toolsOf(value: unknown): { name: string; params?: unknown }[] {
  if (
    !Array.isArray(value) ||
    value.some((tool) => !tool || typeof tool.name !== "string")
  ) {
    throw new Error("Invalid conversation tool configuration.");
  }
  return value;
}

/** Refresh only the original chat's capabilities, never its identity or history. */
export async function synchronizeMichoConversationCapabilities(
  conversationId: string,
  profileId: string,
  profileName: string,
  checkBackend: () => void,
): Promise<void> {
  checkBackend();
  const options = getAgentServerClientOptions();
  const conversations = new ConversationClient(options);
  const profiles = new AgentProfilesClient(options);
  const server = new ServerClient(options);
  try {
    const original = await conversations.getConversation(conversationId);
    checkBackend();
    if (original.launched_agent_profile?.agent_profile_id !== profileId)
      throw new Error("Micho conversation profile changed.");
    const resolved = await profiles.materializeAgentProfile(profileName);
    checkBackend();
    if (!resolved.valid || !resolved.resolved_settings)
      throw new Error("Micho profile could not be resolved.");
    // New SDK diagnostics expose post-assembly specs; settings.tools also lists
    // built-ins that the runtime stores separately in include_default_tools.
    const expected = toolsOf(
      Reflect.get(resolved, "resolved_agent_tools") ??
        resolved.resolved_settings.tools,
    );
    const containsExpected = (actual: unknown, builtins: unknown = []) => {
      const current = toolsOf(actual);
      return expected.every(
        (tool) =>
          (tool.name === SWITCH_TOOL_NAME &&
            Array.isArray(builtins) &&
            builtins.includes(SWITCH_TOOL_CLASS)) ||
          current.some(
            (item) =>
              item.name === tool.name &&
              JSON.stringify(item.params ?? {}) ===
                JSON.stringify(tool.params ?? {}),
          ),
      );
    };
    const info = await server.getServerInfo();
    checkBackend();
    if (!info.capabilities?.includes(CAPABILITY_UPDATE_SUPPORT)) {
      if (
        containsExpected(
          original.agent.tools,
          original.agent.include_default_tools,
        )
      )
        return;
      throw new Error(
        "Restoring tools in this existing Micho chat requires Agent Server capability-update support.",
      );
    }
    // Reopening a running, already-capable chat must not interrupt its work.
    if (
      original.execution_status === "running" &&
      containsExpected(
        original.agent.tools,
        original.agent.include_default_tools,
      )
    )
      return;
    await conversations.sendEvent(
      conversationId,
      { kind: CAPABILITY_UPDATE_KIND, agent_profile_id: profileId },
      { run: false },
    );
    checkBackend();
    const updated = await conversations.getConversation(conversationId);
    checkBackend();
    if (
      updated.launched_agent_profile?.agent_profile_id !== profileId ||
      !containsExpected(
        updated.agent.tools,
        updated.agent.include_default_tools,
      )
    )
      throw new Error("Micho tool update was not applied.");
  } finally {
    conversations.close();
    profiles.close();
    server.close();
  }
}
