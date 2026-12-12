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
