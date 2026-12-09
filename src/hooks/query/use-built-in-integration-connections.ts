interface BuiltInIntegrationConnectionsOptions {
  slackEnabled: boolean;
  jiraEnabled: boolean;
}

/** Local Agent Server has no Cloud-hosted Slack or Jira connection state. */
export function useBuiltInIntegrationConnections(
  _options: BuiltInIntegrationConnectionsOptions,
) {
  return { isSlackConnected: false, isJiraConnected: false };
}
