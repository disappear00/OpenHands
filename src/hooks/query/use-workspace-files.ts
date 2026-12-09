import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";

import AgentServerRuntimeService from "#/api/runtime-service/agent-server-runtime-service";
import {
  getSnapshot,
  subscribeActiveBackend,
} from "#/api/backend-registry/active-store";
import { useActiveConversation } from "#/hooks/query/use-active-conversation";
import { useRuntimeIsReady } from "#/hooks/use-runtime-is-ready";
import { useWorkspaceFileDiscovery } from "./use-workspace-file-discovery";
import {
  buildWindowsWorkspaceFileListCommand,
  buildWorkspaceFileListCommand,
  isWindowsWorkingDir,
  parseWindowsWorkspaceFileList,
  parseWorkspaceFileList,
} from "#/utils/workspace-file-discovery";

export interface WorkspaceFilesResult {
  data: string[] | undefined;
  isLoading: boolean;
  isTruncated?: boolean;
}

/**
 * Local-backend listing: enumerate every regular file beneath the active
 * conversation's working directory via `find` over the agent-server's
 * `/api/bash/execute_bash_command`, excluding common heavy/build directories.
 * Returns paths relative to the working dir (e.g. `src/index.html`).
 *
 * Local Agent Server is the only supported backend.
 */
function useLocalWorkspaceFiles(enabled: boolean): WorkspaceFilesResult {
  const { data: conversation } = useActiveConversation();
  const runtimeIsReady = useRuntimeIsReady({ allowAgentError: true });

  const conversationId = conversation?.id;
  const conversationUrl = conversation?.conversation_url;
  const sessionApiKey = conversation?.session_api_key;
  const workingDir = conversation?.workspace?.working_dir?.trim();
  const discovery = useWorkspaceFileDiscovery(enabled ? workingDir : undefined);
  const { options } = discovery;

  const query = useQuery({
    queryKey: [
      "workspace-files",
      conversationId,
      conversationUrl,
      sessionApiKey,
      workingDir,
      options,
    ],
    queryFn: async () => {
      // Pick the command from the agent-server's own working directory, not
      // the browser's user agent: the two can run on different operating
      // systems (Docker Desktop on Windows runs a Linux agent-server).
      const onWindowsHost = isWindowsWorkingDir(workingDir);
      const result = await AgentServerRuntimeService.executeCommand(
        conversationUrl,
        sessionApiKey,
        onWindowsHost && workingDir
          ? buildWindowsWorkspaceFileListCommand(options, workingDir)
          : buildWorkspaceFileListCommand(options),
        workingDir,
        30,
        conversationId,
      );

      if (result.exit_code !== 0) {
        throw new Error(
          result.stderr?.trim() || "Failed to list workspace files",
        );
      }

      return onWindowsHost && workingDir
        ? parseWindowsWorkspaceFileList(result.stdout, workingDir, options)
        : parseWorkspaceFileList(result.stdout, options.maxFiles);
    },
    enabled:
      enabled &&
      runtimeIsReady &&
      !!conversationId &&
      !!workingDir &&
      !discovery.isLoading,
    retry: false,
    staleTime: 1000 * 30,
    gcTime: 1000 * 60 * 5,
    meta: { disableToast: true },
  });

  return {
    data: query.data?.paths,
    isLoading: discovery.isLoading || query.isLoading,
    isTruncated: query.data?.isTruncated ?? false,
  };
}

/**
 * Lists the files shown in the Files tab for the active conversation.
 *
 * Enumerates the full workspace tree through the local Agent Server.
 */
export function useWorkspaceFiles(): WorkspaceFilesResult {
  useSyncExternalStore(subscribeActiveBackend, getSnapshot, getSnapshot);
  return useLocalWorkspaceFiles(true);
}
