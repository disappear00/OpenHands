import { useQuery } from "@tanstack/react-query";
import BashService from "#/api/bash-service/bash-service.api";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { useUserConversation } from "./use-user-conversation";

export const BASH_COMMAND_LOGS_QUERY_KEY = ["bash-command-logs"] as const;

/**
 * Reasons the modal can't fetch logs from a cloud sandbox, in priority
 * order. The hook surfaces at most one of these so the UI can render a
 * targeted message instead of a raw error.
 */
export type SandboxIssue =
  | "missing" // sandbox has been deleted (or conversation has no runtime URL)
  | "paused" // sandbox is paused — needs resuming
  | "starting" // sandbox is still booting
  | "errored" // sandbox is in a terminal error state
  | "unreachable"; // bash query attempted and failed at the network layer

interface RuntimeTarget {
  url: string | null;
  sessionApiKey: string | null;
}

interface UseBashCommandLogsOptions {
  /**
   * The agent-server conversation that hosts the bash command. Used to
   * resolve `conversation_url` and `session_api_key` for cloud
   * backends, and to gate the query on `sandbox_status` so we don't
   * fire requests at known-unreachable sandboxes.
   */
  conversationId: string | null | undefined;
  /** Retained for existing local activity-log call sites; unused locally. */
  sandboxId?: string | null;
  bashCommandId: string | null | undefined;
  enabled?: boolean;
}

export function useBashCommandLogs(options: UseBashCommandLogsOptions) {
  const { conversationId, bashCommandId, enabled = true } = options;
  const active = useActiveBackend();

  // Only resolve the runtime when the modal is open. RunLogsModal mounts
  // (closed) for every activity-log row, so an unconditional lookup would fire
  // one /api/conversations request per row on page load. Passing null when
  // disabled trips each lookup hook's own `!!id` gate.
  const viaConversation = enabled && !!conversationId;
  const conversationQuery = useUserConversation(
    viaConversation ? (conversationId as string) : null,
  );
  const conversation = conversationQuery.data;

  let runtime: RuntimeTarget | null = null;
  let isResolvingRuntime = false;
  let conversationMissing = false;
  const preflightIssue: SandboxIssue | null = null;

  if (viaConversation) {
    // `isLoading`, not `isPending`: a query that is disabled — including
    // when `useUserConversation` disables itself — stays `pending` forever
    // without ever fetching, and reporting that as "resolving" is what left
    // the modal loading with no request in flight.
    isResolvingRuntime = conversationQuery.isLoading;
    if (conversationQuery.isFetched) {
      if (!conversation) {
        conversationMissing = true;
      } else {
        runtime = {
          url: conversation.conversation_url ?? null,
          sessionApiKey: conversation.session_api_key ?? null,
        };
      }
    }
  }

  if (!runtime) {
    runtime = {
      url: conversation?.conversation_url ?? null,
      sessionApiKey: conversation?.session_api_key ?? null,
    };
  }

  const runtimeUrl = runtime?.url ?? null;
  const sessionApiKey = runtime?.sessionApiKey ?? null;

  // Cloud needs the runtime URL before it can talk to the agent-server;
  // local does not.
  const hasRequiredAuth = true;
  const canFire =
    enabled &&
    !!bashCommandId &&
    hasRequiredAuth &&
    !preflightIssue &&
    !conversationMissing;

  const query = useQuery({
    queryKey: [
      ...BASH_COMMAND_LOGS_QUERY_KEY,
      bashCommandId,
      runtimeUrl,
      sessionApiKey,
      active.backend.id,
      active.orgId,
    ],
    queryFn: () =>
      BashService.listOutputs(
        runtimeUrl,
        sessionApiKey,
        bashCommandId as string,
      ),
    enabled: canFire,
    // Completed-run logs don't change — cache long enough that reopening
    // the modal is instant but not forever.
    staleTime: 60 * 1000,
    gcTime: 5 * 60 * 1000,
    retry: false,
  });

  // If the request fired and failed in a way that suggests the
  // sandbox is gone/unreachable, surface it as a sandbox issue so the
  // modal can render the matching empty state instead of a raw error.
  const fetchIssue = null;
  const sandboxIssue: SandboxIssue | null = preflightIssue ?? fetchIssue;

  return {
    data: query.data,
    /**
     * Set only when the request actually fired and failed AND the
     * failure isn't already classified as a sandbox issue. The modal
     * should render `sandboxIssue` first and only fall back to this.
     */
    error: fetchIssue ? null : query.error,
    isFetching: query.isFetching,
    isPending: query.isPending,
    /**
     * True while we're still resolving the runtime URL through the
     * conversation or, failing that, the sandbox.
     */
    isResolvingConversation: isResolvingRuntime,
    /** Cloud-only: conversation lookup failed (deleted or no access). */
    conversationMissing,
    /**
     * Reason the bash query couldn't / didn't usefully complete. Always
     * null for healthy cloud sandboxes and for local backends.
     */
    sandboxIssue,
  };
}
