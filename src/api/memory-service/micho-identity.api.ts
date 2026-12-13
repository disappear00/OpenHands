import { getActiveBackend } from "#/api/backend-registry/active-store";
import { ensureMichoProfile } from "#/utils/micho-profile";
import { getMemoryServiceClient } from "./memory-service.api";

/** Profile identity, not a selected conversation, owns Micho's durable state. */
export async function ensureMichoIdentity() {
  const owner = getActiveBackend();
  const checkOwner = () => {
    const active = getActiveBackend();
    if (
      owner.backend.kind !== "local" ||
      active.backend.kind !== "local" ||
      active.backend.id !== owner.backend.id ||
      active.orgId !== owner.orgId ||
      (active.backend.connectionRevision ?? 0) !==
        (owner.backend.connectionRevision ?? 0)
    )
      throw new Error("Micho backend changed.");
  };
  checkOwner();
  const memory = getMemoryServiceClient();
  const existing = await memory.getMichoIdentity();
  checkOwner();
  if (existing?.backendId && existing.backendId !== owner.backend.id)
    throw new Error("Micho belongs to another backend.");
  const profile = await ensureMichoProfile(existing?.profileId);
  if (!profile.id) throw new Error("Micho profile has no stable identity.");
  checkOwner();
  const identity = await memory.setMichoIdentity({
    backendId: owner.backend.id,
    profileId: profile.id,
    updatedAt: existing?.updatedAt ?? new Date().toISOString(),
  });
  checkOwner();
  return { identity, profile, checkOwner };
}
