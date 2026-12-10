import { getActiveBackend } from "#/api/backend-registry/active-store";

export function agentProfileSupportsSecretRefs(): boolean {
  return true;
}

/** Only offer profile instructions where launches apply them. */
export function agentProfileSupportsInstructions(): boolean {
  return true;
}

export function agentProfileSupportsTools(): boolean {
  return true;
}

export function agentProfileSupportsSkills(): boolean {
  return true;
}

export function agentProfileSupportsRouter(): boolean {
  return true;
}
