interface BuiltInIntegrationConnectionsOptions {
  slackEnabled: boolean;
  jiraEnabled: boolean;
}

export function useBuiltInIntegrationConnections(
  _options: BuiltInIntegrationConnectionsOptions,
) {
  return { isSlackConnected: false, isJiraConnected: false };
}
