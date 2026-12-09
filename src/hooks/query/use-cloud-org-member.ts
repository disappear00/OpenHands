/** Local Agent Server has no Cloud organization member directory. */
interface OrganizationMember {
  email?: string;
}

export function useCloudOrgMember(_userId: string | undefined) {
  return {
    data: undefined as OrganizationMember | undefined,
    isLoading: false,
    isPending: false,
    isError: false,
  };
}

export function useCloudOrgMembers(
  _userIds: readonly string[],
  _options?: { enabled?: boolean },
) {
  return new Map<string, { email: string | undefined; isLoading: boolean }>();
}
