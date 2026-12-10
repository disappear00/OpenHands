import { useQuery } from "@tanstack/react-query";
import { ServerClient } from "@openhands/typescript-client/clients";
import { getAgentServerClientOptions } from "#/api/agent-server-client-options";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { CONVERSATION_CONFIGURATION_QUERY_KEYS } from "./query-keys";

const CONFIGURATION_ADDITIONS_CAPABILITY =
  "conversation_configuration_additions_v1";
const MCP_INSTALL_CAPABILITY = "conversation_mcp_install_v1";
const MODEL_ROUTER_ROUTES_CAPABILITY = "conversation_model_router_routes_v1";

interface ConversationRuntimeCapabilityOptions {
  conversationUrl?: string | null;
  sessionApiKey?: string | null;
  sandboxStatus?: string | null;
}

function hasCapability(
  capabilities: string[] | undefined,
  capability: string,
): boolean {
  return capabilities?.includes(capability) === true;
}

/**
 * A disabled query must not expose a cached capability answer to the Home
 * composer after the user leaves a conversation.
 */
function capabilitiesWhenEnabled(
  enabled: boolean,
  capabilities: string[] | undefined,
): string[] | undefined {
  return enabled ? capabilities : undefined;
}

function useRuntimeConfigurationCapabilities(
  enabled: boolean,
  runtime: ConversationRuntimeCapabilityOptions = {},
) {
  const { backend } = useActiveBackend();
  const runtimeUrl = backend.host;
  const apiKey = backend.apiKey;
  const isRuntimeReachable =
    backend.kind === "local" || runtime.sandboxStatus === "RUNNING";
  const shouldQuery = enabled && !!runtimeUrl && isRuntimeReachable;

  // The connection revision/runtime URL change with credentials; keep API keys out of the cache key.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps
  const { data } = useQuery({
    queryKey: CONVERSATION_CONFIGURATION_QUERY_KEYS.runtimeCapability(
      backend.id,
      backend.connectionRevision,
      runtimeUrl ?? null,
    ),
    queryFn: async () => {
      const info = await new ServerClient(
        getAgentServerClientOptions({
          host: backend.host,
          apiKey,
          sessionApiKey: apiKey,
        }),
      ).getServerInfo();
      return info.capabilities ?? [];
    },
    enabled: shouldQuery,
    staleTime: 5 * 60 * 1000,
    retry: false,
    meta: { disableToast: true },
  });
  return { data: capabilitiesWhenEnabled(enabled, data) };
}

export function useConversationConfigurationCapability(
  enabled: boolean,
  runtime?: ConversationRuntimeCapabilityOptions,
) {
  const { data: runtimeCapabilities } = useRuntimeConfigurationCapabilities(
    enabled,
    runtime,
  );
  const runtimeSupportsConfiguration = hasCapability(
    runtimeCapabilities,
    CONFIGURATION_ADDITIONS_CAPABILITY,
  );
  return {
    data: runtimeSupportsConfiguration,
  };
}

export function useConversationMcpCapabilities(
  enabled: boolean,
  runtime?: ConversationRuntimeCapabilityOptions,
) {
  const { data: runtimeCapabilities } = useRuntimeConfigurationCapabilities(
    enabled,
    runtime,
  );
  const runtimeSupportsMcp = hasCapability(
    runtimeCapabilities,
    MCP_INSTALL_CAPABILITY,
  );
  return {
    canInstall: runtimeSupportsMcp,
  };
}

export function useConversationLlmCapabilities(
  enabled: boolean,
  runtime?: ConversationRuntimeCapabilityOptions,
) {
  const { data: runtimeCapabilities } = useRuntimeConfigurationCapabilities(
    enabled,
    runtime,
  );
  const runtimeSupportsRouter = hasCapability(
    runtimeCapabilities,
    MODEL_ROUTER_ROUTES_CAPABILITY,
  );
  return {
    canRoute: runtimeSupportsRouter,
  };
}
