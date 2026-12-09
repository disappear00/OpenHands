import { useQuery } from "@tanstack/react-query";

export interface LocalServiceAccount {
  id: string;
  name: string;
  is_disabled?: boolean;
}

/**
 * Whether the service-account run-as UI applies: a cloud team workspace whose
 * automation service advertises `serviceAccountRunAs`, for a caller with
 * `manage_automations`. Hidden on local, on personal workspaces (the org id is
 * the user id), without the capability, and for members.
 */
export function useServiceAccountRunAsEnabled(): boolean {
  return false;
}

/**
 * The org's service accounts, for the run-as picker and for naming the
 * service account an automation runs as. Disabled unless
 * {@link useServiceAccountRunAsEnabled}; the enterprise list needs
 * `manage_service_accounts`, which owners and admins hold along with
 * `manage_automations`.
 */
export function useServiceAccounts() {
  return useQuery<LocalServiceAccount[]>({
    queryKey: ["local-service-accounts"],
    queryFn: async () => [],
    enabled: false,
    staleTime: 1000 * 60 * 5,
    retry: false,
    meta: { disableToast: true },
  });
}
