import { useCallback } from "react";
import { useUserProviders } from "#/hooks/use-user-providers";
import type { Provider } from "#/types/settings";

const NATIVE_PROVIDER_BY_ENTRY_ID: Record<string, Provider> = {};

export interface NativeGitIntegration {
  provider: Provider;
  isConnected: boolean;
}

export function isNativeGitCandidate(entryId: string): boolean {
  return Object.hasOwn(NATIVE_PROVIDER_BY_ENTRY_ID, entryId);
}

/** Local Agent Server does not expose Cloud-native integrations. */
export function useNativeGitIntegrations() {
  const { providers: connectedProviders } = useUserProviders();
  const getNativeIntegration = useCallback(
    (entryId: string): NativeGitIntegration | null => {
      const provider = NATIVE_PROVIDER_BY_ENTRY_ID[entryId];
      if (!provider) return null;
      return { provider, isConnected: connectedProviders.includes(provider) };
    },
    [connectedProviders],
  );

  return {
    getNativeIntegration,
    builtInIntegrations: new Set<string>(),
    isJiraEnabled: false,
    isLinearEnabled: false,
    isSlackEnabled: false,
    deploymentMode: null,
    isLoading: false,
  };
}
