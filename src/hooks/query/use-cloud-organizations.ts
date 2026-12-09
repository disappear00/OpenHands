import type { Backend } from "#/api/backend-registry/types";

export interface LocalOrganizationDirectoryEntry {
  backend: Backend;
  isLoading: boolean;
  isSuccess: boolean;
  isFetching: boolean;
  isError: boolean;
  isAuthorizationError: boolean;
  hasData: boolean;
  refetch: () => unknown;
  orgs: { id: string; name: string; is_personal?: boolean }[];
  currentOrgId: string | null;
}

/** Local Agent Server has no Cloud organization directory. */
export function useAllCloudOrganizations(): Record<
  string,
  LocalOrganizationDirectoryEntry
> {
  return {};
}
