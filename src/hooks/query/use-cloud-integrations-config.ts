import type { Provider } from "#/types/settings";

export interface LocalIntegrationsConfig {
  providersConfigured: Provider[];
  isJiraEnabled: boolean;
  isJiraDcEnabled: boolean;
  isLinearEnabled: boolean;
  isSlackEnabled: boolean;
  deploymentMode: null;
  isOrgMcpServersEnabled: boolean;
  isAgentProfilesEnabled: boolean;
  isServiceAccountsEnabled: boolean;
  isOauthV2LoginEnabled: boolean;
  isModelRouterEnabled: boolean;
  isFactoriesEnabled: boolean;
  isCanvasAppsEnabled: boolean;
}

const LOCAL_CONFIG: LocalIntegrationsConfig = {
  providersConfigured: [],
  isJiraEnabled: false,
  isJiraDcEnabled: false,
  isLinearEnabled: false,
  isSlackEnabled: false,
  deploymentMode: null,
  isOrgMcpServersEnabled: false,
  isAgentProfilesEnabled: true,
  isServiceAccountsEnabled: false,
  isOauthV2LoginEnabled: false,
  isModelRouterEnabled: false,
  isFactoriesEnabled: false,
  isCanvasAppsEnabled: false,
};

/** Local Agent Server has no remote integrations catalog. */
export function useCloudIntegrationsConfig(_options?: { enabled?: boolean }) {
  return {
    data: LOCAL_CONFIG,
    isLoading: false,
    isPending: false,
  };
}
