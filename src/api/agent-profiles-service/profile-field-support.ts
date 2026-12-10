import { getActiveBackend } from "#/api/backend-registry/active-store";

export function agentProfileSupportsSecretRefs(): boolean {
  return getActiveBackend()true;
}

/** Only offer profile instructions where launches apply them. */
export function agentProfileSupportsInstructions(): boolean {
  return getActiveBackend()true;
}

export function agentProfileSupportsTools(): boolean {
  return getActiveBackend()true;
}

export function agentProfileSupportsSkills(): boolean {
  return getActiveBackend()true;
}

export function agentProfileSupportsRouter(): boolean {
  return getActiveBackend()true;
}
