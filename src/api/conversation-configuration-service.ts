import type { MCPConfig, SecretObject } from "@openhands/typescript-client";
import {
  AgentServerClient,
  ConversationClient,
} from "@openhands/typescript-client/clients";
import { getAgentServerClientOptions } from "./agent-server-client-options";
import {
  buildCustomSecrets,
  type CustomSecretInput,
} from "./agent-server-adapter";
import { mergeMemoryMcpConfig } from "#/utils/memory-mcp-config";

// Temporary mirrors of software-agent-sdk endpoints until its TypeScript client is published.
export interface AddConversationMcpServersRequest {
  mcp_servers?: MCPConfig;
  mcp_server_names?: string[];
}

export interface UpdateConversationSecretsRequest {
  secrets?: Record<string, SecretObject>;
  secret_names?: string[];
}

export interface ConversationConfigurationSuccess {
  success: boolean;
}

export function selectConversationMcpServers(
  mcpConfig: MCPConfig | undefined,
  refs: string[],
): MCPConfig {
  const selected: MCPConfig = {};
  for (const ref of refs) {
    const server = mcpConfig?.[ref];
    if (server) selected[ref] = server;
  }
  return selected;
}

/** Explicit opt-in merge used by the local managed-memory owner. */
export function mergeManagedMemoryMcpServers(
  existing: MCPConfig,
  memory: MCPConfig,
): MCPConfig {
  return mergeMemoryMcpConfig(existing, memory);
}

export async function addConversationMcpServers(
  conversationId: string,
  request: AddConversationMcpServersRequest,
): Promise<ConversationConfigurationSuccess> {
  const client = new AgentServerClient(getAgentServerClientOptions());
  try {
    return await client.post<ConversationConfigurationSuccess>(
      `/api/conversations/${encodeURIComponent(conversationId)}/mcp`,
      { mcp_servers: request.mcp_servers ?? {} },
    );
  } finally {
    client.close();
  }
}

export async function updateConversationSecrets(
  conversationId: string,
  request: UpdateConversationSecretsRequest,
): Promise<ConversationConfigurationSuccess> {
  return new ConversationClient(getAgentServerClientOptions()).updateSecrets(
    conversationId,
    { secrets: request.secrets ?? {} },
  );
}

export async function addConversationSecretRefs(
  conversationId: string,
  secretsToAdd: CustomSecretInput[],
): Promise<ConversationConfigurationSuccess> {
  const secrets = buildCustomSecrets(secretsToAdd);
  if (!secrets) return { success: true };
  return updateConversationSecrets(conversationId, { secrets });
}
