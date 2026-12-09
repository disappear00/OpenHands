import type { Provider } from "#/types/settings";

/** @deprecated Cloud settings are no longer supported by the local Canvas. */
export interface CloudIntegrationsConfig {
  providersConfigured: Provider[];
  isJiraEnabled: boolean;
  isJiraDcEnabled: boolean;
  isLinearEnabled: boolean;
  isSlackEnabled: boolean;
  deploymentMode: string | null;
  isOrgMcpServersEnabled: boolean;
  isAgentProfilesEnabled: boolean;
  isServiceAccountsEnabled: boolean;
  isOauthV2LoginEnabled: boolean;
  isModelRouterEnabled: boolean;
  isFactoriesEnabled: boolean;
  isCanvasAppsEnabled?: boolean;
}

/** @deprecated Cloud transport has been removed. */
export async function fetchCloudIntegrationsConfig(): Promise<CloudIntegrationsConfig> {
  throw new Error("Cloud settings are not available in local mode");
}

/** @deprecated Cloud transport has been removed. */
export async function fetchCloudSettings(): Promise<never> {
  throw new Error("Cloud settings are not available in local mode");
}

/** @deprecated Cloud transport has been removed. */
export async function saveCloudSettings(_diff: unknown): Promise<never> {
  throw new Error("Cloud settings are not available in local mode");
}

/** @deprecated Cloud transport has been removed. */
export async function fetchCloudSettingsSchema(): Promise<never> {
  throw new Error("Cloud settings are not available in local mode");
}

/** @deprecated Cloud transport has been removed. */
export async function fetchCloudConversationSettingsSchema(): Promise<never> {
  throw new Error("Cloud settings are not available in local mode");
}

/** @deprecated Cloud transport has been removed. */
export async function fetchCloudSlackStatus(): Promise<never> {
  throw new Error("Cloud settings are not available in local mode");
}

/** @deprecated Cloud transport has been removed. */
export async function fetchCloudJiraLinkStatus(): Promise<never> {
  throw new Error("Cloud settings are not available in local mode");
}
