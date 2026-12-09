import { useQuery } from "@tanstack/react-query";

interface LocalBudget {
  enabled: boolean;
  monthly_limit?: number | null;
  org_monthly_limit?: number | null;
  limit_reached_instructions?: string | null;
}

/**
 * The caller's own budget in the active org, via
 * `GET /api/organizations/{orgId}/budgets/me`. Disabled on local backends and
 * until an org is active. A failure stays quiet: it means the backend has no
 * budget details to offer.
 */
export function useCloudMyBudget(_options: { enabled: boolean }) {
  return useQuery<LocalBudget | null>({
    queryKey: ["local-budget"],
    queryFn: async () => null,
    enabled: false,
    retry: false,
    meta: { disableToast: true },
  });
}
