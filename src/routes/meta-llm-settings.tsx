import { MetaLlmSettingsView } from "#/components/features/settings/meta-llm-profiles";

/**
 * Settings route for managing *meta-profiles* — declarative model-routing
 * configurations consumed by the agent's ``route_task_to_model`` tool.
 *
 * Meta-profiles are stored on the local agent-server and consumed by the
 * model-routing tool.
 *
 * Note: This is a route file, only the router should import the default export.
 */
export default function MetaLlmSettingsRoute() {
  return <MetaLlmSettingsView />;
}
