import { describe, expect, it } from "vitest";
import { getMichoSessionBinding } from "./use-bind-micho-session";

describe("Micho session binding", () => {
  it("does not bind a task placeholder", () => {
    expect(
      getMichoSessionBinding(
        {
          id: "task-start-1",
          launched_agent_profile: {
            agent_profile_id: "micho-profile",
            revision: 1,
          },
        } as never,
        "micho-profile",
        "default-local",
        "2026-12-11T12:00:00.000Z",
      ),
    ).toBeNull();
  });

  it("binds only the real conversation returned after task polling", () => {
    expect(
      getMichoSessionBinding(
        {
          id: "conversation-real",
          launched_agent_profile: {
            agent_profile_id: "micho-profile",
            revision: 1,
          },
        } as never,
        "micho-profile",
        "default-local",
        "2026-12-11T12:00:00.000Z",
      ),
    ).toEqual({
      conversationId: "conversation-real",
      profileId: "micho-profile",
      backendId: "default-local",
      updatedAt: "2026-12-11T12:00:00.000Z",
    });
  });
});
