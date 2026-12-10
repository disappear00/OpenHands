import { useQuery } from "@tanstack/react-query";
import type { VSCodeStatusResponse } from "@openhands/typescript-client";
import { useTranslation } from "react-i18next";
import { useConversationId } from "#/hooks/use-conversation-id";
import { I18nKey } from "#/i18n/declaration";
import ConversationService from "#/api/conversation-service/conversation-service.api";
import AgentServerConversationService from "#/api/conversation-service/agent-server-conversation-service.api";
import { transformVSCodeUrl } from "#/utils/vscode-url-helper";
import { useRuntimeIsReady } from "#/hooks/use-runtime-is-ready";
import { useActiveConversation } from "#/hooks/query/use-active-conversation";
import { isExecutionPaused } from "#/utils/status";
import {
  getOriginVSCodeBasePath,
  isVSCodeUrlServedByOrigin,
} from "#/utils/vscode-origin";

interface VSCodeUrlResult {
  url: string | null;
}

export const useUnifiedVSCodeUrl = () => {
  const { t } = useTranslation("openhands");
  const { conversationId } = useConversationId();
  const runtimeIsReady = useRuntimeIsReady({ allowAgentError: true });
  const { data: conversation } = useActiveConversation();

  const conversationUrl = conversation?.conversation_url ?? null;
  const sessionApiKey = conversation?.session_api_key ?? null;
  // Paused Local conversations still have a reachable agent-server, so probe
  // editor availability instead of leaving `isUnavailable` false until click.
  const canQueryLocalEditor =
    runtimeIsReady || isExecutionPaused(conversation?.execution_status);

  // The origin half of the availability question. The agent-server will
  // happily report an editor this page has no route to — see
  // `#/utils/vscode-origin`. `null` means this origin serves no editor, in
  // which case there is nothing to probe for and nothing to render.
  const originBasePath = getOriginVSCodeBasePath();
  const originServesEditor = originBasePath !== null;

  // Capability probe. `/api/vscode/status` answers 200 with
  // `enabled: false` when the deployment set `enable_vscode: false`, so a
  // deliberately editor-less deployment is a value here rather than an
  // error — unlike `/api/vscode/url`, which answers 503 and is therefore
  // indistinguishable from an auth, proxy, or server failure.
  //
  // Gating the URL request on this means a disabled editor never issues
  // the 503 in the first place, so the global error toast needs no
  // blanket suppression and genuine failures stay observable.
  const statusQuery = useQuery<VSCodeStatusResponse>({
    queryKey: [
      "unified",
      "vscode_status",
      "local",
      conversationId,
      conversationUrl,
      sessionApiKey,
    ],
    queryFn: () =>
      AgentServerConversationService.getVSCodeStatus(
        conversationUrl,
        sessionApiKey,
      ),
    enabled: originServesEditor && canQueryLocalEditor && !!conversationId,
    refetchOnMount: true,
  });

  // `enabled: false` is the deployment switch. `running: false` alongside
  // `enabled: true` means the process failed to start or has died: the
  // agent-server awaits `VSCodeService.start()` in its lifespan before it
  // serves any request, so this is a terminal state rather than a startup
  // window we would be racing.
  const editorIsAvailable =
    statusQuery.data?.enabled === true && statusQuery.data?.running === true;

  const localQuery = useQuery<VSCodeUrlResult>({
    // Include conversation host + key in the cache key so different
    // conversations don't share VSCode URL data.
    queryKey: [
      "unified",
      "vscode_url",
      "local",
      conversationId,
      conversationUrl,
      sessionApiKey,
    ],
    queryFn: async () => {
      if (!conversationId) throw new Error("No conversation ID");

      const response = await AgentServerConversationService.getVSCodeUrl(
        conversationId,
        conversationUrl,
        sessionApiKey,
      ).catch(() => ConversationService.getVSCodeUrl(conversationId));

      return { url: transformVSCodeUrl(response.vscode_url) };
    },
    enabled:
      originServesEditor &&
      canQueryLocalEditor &&
      !!conversationId &&
      editorIsAvailable,
    refetchOnMount: true,
    retry: 3,
  });

  const data = localQuery.data;
  const isLoading = statusQuery.isLoading || localQuery.isLoading;
  const isError = statusQuery.isError || localQuery.isError;
  const isSuccess = localQuery.isSuccess;
  const status = localQuery.status;
  const error = statusQuery.error ?? localQuery.error;
  const refetch = async () => {
    const result = await localQuery.refetch();
    return { data: result.data };
  };
  const isUnavailable =
    !originServesEditor ||
    (statusQuery.isSuccess && !editorIsAvailable) ||
    (isSuccess && !localQuery.data?.url) ||
    (isSuccess &&
      !isVSCodeUrlServedByOrigin(localQuery.data?.url, originBasePath));

  // Derive the i18n'd "URL unavailable" message outside `queryFn` so the
  // queryKey doesn't have to include `t`.
  const errorMessage =
    data && !data.url ? t(I18nKey.VSCODE$URL_NOT_AVAILABLE) : null;

  return {
    data: data ? { ...data, error: errorMessage } : undefined,
    error,
    isLoading,
    isError,
    isSuccess,
    isUnavailable,
    status,
    refetch,
  };
};
