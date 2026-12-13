import { MemoryError } from "../client.mjs";
import { isWithinApprovedRoot } from "../path-authorization.mjs";

/** Source text/metadata cannot grant task tools access to an unapproved folder. */
export function michoWorkingDirectory(store, ref) {
  const roots = store.getSource(ref.sourceId)?.approvedRoots ?? [];
  const cwd = store.getConversation(ref.sourceId, ref.sessionId)?.cwd;
  if (isWithinApprovedRoot(roots, cwd)) return cwd;
  const fallback = roots.find((root) => isWithinApprovedRoot(roots, root));
  if (!fallback) throw new MemoryError("FORBIDDEN");
  return fallback;
}
