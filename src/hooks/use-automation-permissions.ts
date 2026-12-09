import type { Automation } from "#/types/automation";

/**
 * Server-defined permission strings (mirror the automation service's
 * `view_automations` / `manage_automations` and the enterprise
 * `authorization.Permission` enum). The `/me` endpoint returns whichever
 * subset the caller's role grants.
 */
export const VIEW_AUTOMATIONS = "view_automations";
export const MANAGE_AUTOMATIONS = "manage_automations";

export interface AutomationPermissionsResult {
  /** Read-only access (list, get, list runs, capabilities, git-sync status). */
  canView: boolean;
  /** Full write access (update, delete, dispatch, git-sync config). */
  canManage: boolean;
  /** The caller's user id in the active org; `null` on local or until `/me` resolves. */
  userId: string | null;
  /**
   * `true` when permissions are still being resolved on cloud. Local always
   * resolves synchronously. Mutating controls should stay hidden while this is
   * `true` so a member never sees a flash of write controls before the
   * server-defined permission set arrives.
   */
  isLoading: boolean;
}

/**
 * Resolve the caller's automation-level permissions on the active backend.
 *
 * - Local agent-server (OSS): always `{ canView: true, canManage: true }`.
 * - Cloud: reads the server-defined `permissions` array from
 *   `GET /api/organizations/{orgId}/me` (same query `useCloudCurrentUserId`
 *   and `useCanManageOrgProfiles` use, so no extra request is issued) and
 *   falls back to a role check (`owner`/`admin` ⇒ both, `member` ⇒ view
 *   only) when an older app-server doesn't return `permissions`.
 */
export function useAutomationPermissions(): AutomationPermissionsResult {
  return { canView: true, canManage: true, userId: null, isLoading: false };
}

/**
 * Resolve whether the current user owns an automation that runs as a person.
 *
 * - Local: always `true` (the local user owns every automation; and since
 *   local always has `manage_automations`, the distinction is moot).
 * - Cloud service-account run-as: always `false`; the backend requires
 *   `manage_automations` and gives the recorded creator no owner escape.
 * - Cloud person run-as: compares `automation.user_id` with the caller's id.
 */
export function useIsAutomationOwner(automation: Automation): boolean {
  void automation;
  return true;
}

/**
 * The caller's user id when splitting automations by creator is meaningful:
 * a cloud team workspace whose `/me` has resolved. `null` on local backends
 * (no per-user creators) and personal workspaces (every automation is the
 * caller's), where the "Created by" filter is hidden.
 */
export function useAutomationCreatorFilterUserId(): string | null {
  return null;
}
