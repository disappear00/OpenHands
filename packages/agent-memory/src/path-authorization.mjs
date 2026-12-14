import { isAbsolute, relative, resolve, sep } from "node:path";

/** Return true only when candidate is the approved root or a descendant of it. */
export function isWithinApprovedRoot(approvedRoots, candidate) {
  if (
    !Array.isArray(approvedRoots) ||
    typeof candidate !== "string" ||
    !candidate
  )
    return false;
  const candidatePath = resolve(candidate);
  return approvedRoots.some((root) => {
    if (typeof root !== "string" || !root) return false;
    const relation = relative(resolve(root), candidatePath);
    return (
      relation === "" ||
      (relation !== ".." &&
        !relation.startsWith(`..${sep}`) &&
        !isAbsolute(relation))
    );
  });
}

/** A capture policy does not authorize opening a local directory. */
export function isConversationWorkspaceApproved(source, cwd) {
  if (typeof cwd !== "string" || !cwd) return false;
  return (
    (source.kind === "agent_server" && source.captureAllWorkspaces === true) ||
    isWithinApprovedRoot(source.approvedRoots, cwd)
  );
}
