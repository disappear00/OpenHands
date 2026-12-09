import React from "react";
import { useUserProviders } from "#/hooks/use-user-providers";
import type { GitProviderOption } from "#/utils/git-provider-option";
import { getProviderName } from "#/utils/utils";

/** The connected Git provider types available to a local repository picker. */
export function useGitProviderOptions() {
  const { providers, isLoadingSettings } = useUserProviders();
  const options = React.useMemo<GitProviderOption[]>(
    () =>
      providers.map((provider) => ({
        provider,
        gitProviderId: null,
        label: getProviderName(provider),
      })),
    [providers],
  );

  return { options, isScoped: false, isLoading: isLoadingSettings };
}
