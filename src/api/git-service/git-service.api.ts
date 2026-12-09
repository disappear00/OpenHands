import { GitClient } from "@openhands/typescript-client/clients";
import { RepositoryPage, BranchPage, InstallationPage } from "#/types/git";
import { Provider } from "#/types/settings";
import { getAgentServerClientOptions } from "../agent-server-client-options";

const safeProvider = (value: string): Provider => value as Provider;

/**
 * Guard against null/undefined provider values that would result in
 * invalid API requests (e.g., "?provider=undefined"). Returns true
 * if the provider is falsy and the request should be skipped.
 */
const isInvalidProvider = (provider: string | null | undefined): boolean =>
  !provider || provider === "undefined" || provider === "null";

const EMPTY_REPOSITORY_PAGE: RepositoryPage = { items: [], next_page_id: null };
const EMPTY_BRANCH_PAGE: BranchPage = { items: [], next_page_id: null };
const EMPTY_INSTALLATION_PAGE: InstallationPage = {
  items: [],
  next_page_id: null,
};

function normalizeRepositoryPage(page: RepositoryPage): RepositoryPage {
  return {
    items: page.items.map((repo) => ({
      ...repo,
      git_provider: safeProvider(repo.git_provider),
    })),
    next_page_id: page.next_page_id ?? null,
    ...(page.missing_token !== undefined
      ? { missing_token: page.missing_token }
      : {}),
  };
}

async function searchAgentServerRepositories(args: {
  provider: string;
  query?: string;
  limit?: number;
  pageId?: string;
}): Promise<RepositoryPage> {
  const page = await new GitClient(
    getAgentServerClientOptions(),
  ).searchRepositories(args);
  return normalizeRepositoryPage(page as RepositoryPage);
}

class GitService {
  static async searchGitRepositories(
    query: string,
    provider: string,
    limit = 100,
    pageId?: string,
    _installationId?: string,
    _gitProviderId?: number | null,
  ): Promise<RepositoryPage> {
    if (isInvalidProvider(provider)) {
      return EMPTY_REPOSITORY_PAGE;
    }
    return searchAgentServerRepositories({
      provider,
      query: query || undefined,
      limit,
      pageId,
    });
  }

  static async retrieveUserGitRepositories(
    provider: string,
    pageId?: string,
    limit = 30,
    _installationId?: string,
    _gitProviderId?: number | null,
  ): Promise<RepositoryPage> {
    if (isInvalidProvider(provider)) {
      return EMPTY_REPOSITORY_PAGE;
    }
    return searchAgentServerRepositories({
      provider,
      limit,
      pageId,
    });
  }

  static async retrieveInstallationRepositories(
    _provider: string,
    _installationIndex: number,
    _installations: string[],
    _pageId?: string,
    _limit = 30,
    _gitProviderId?: number | null,
  ): Promise<RepositoryPage> {
    return EMPTY_REPOSITORY_PAGE;
  }

  /**
   * The repository's default branch, for repositories whose list entry has
   * no `main_branch`. Null when it is unknown.
   */
  static async getRepositoryDefaultBranch(
    _repository: string,
    _provider: string,
    _gitProviderId?: number | null,
  ): Promise<string | null> {
    return null;
  }

  static async getRepositoryBranches(
    _repository: string,
    _provider: string,
    _query: string = "",
    _pageId?: string,
    _limit = 30,
    _gitProviderId?: number | null,
  ): Promise<BranchPage> {
    return EMPTY_BRANCH_PAGE;
  }

  static async searchRepositoryBranches(
    _repository: string,
    _provider: string,
    _query: string,
    _pageId?: string,
    _limit = 30,
    _gitProviderId?: number | null,
  ): Promise<BranchPage> {
    return EMPTY_BRANCH_PAGE;
  }

  static async getUserInstallations(
    _provider: string,
    _pageId?: string,
    _limit = 100,
    _gitProviderId?: number | null,
  ): Promise<InstallationPage> {
    return EMPTY_INSTALLATION_PAGE;
  }
}

export default GitService;
