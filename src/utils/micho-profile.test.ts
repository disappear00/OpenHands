import { describe, expect, it } from "vitest";
import type { AgentProfileSummary } from "#/api/agent-profiles-service/agent-profiles-service.api";
import { getMichoUserPersona } from "@openhands/agent-memory";
import {
  buildMichoProfileSaveInput,
  findMichoProfile,
  MICHO_PERSONA,
  MICHO_PROFILE_NAME,
} from "./micho-profile";

describe("Micho profile definition", () => {
  it("creates a restricted OpenHands profile with the fixed persona", () => {
    const profile = buildMichoProfileSaveInput("local-llm");
    expect(profile).toMatchObject({
      agent_kind: "openhands",
      llm_profile_ref: "local-llm",
      mcp_server_refs: ["agent-memory"],
      secret_refs: [],
      tools: [],
      condenser: {
        enabled: true,
        max_size: 80,
        max_tokens: 12000,
        keep_first: 0,
      },
    });
    expect(getMichoUserPersona(profile.persona)).toBe(MICHO_PERSONA);
  });

  it("does not confuse display names with another profile", () => {
    const profiles: AgentProfileSummary[] = [
      {
        id: "other",
        name: "Micho helper",
        agent_kind: "openhands",
        revision: 1,
        llm_profile_ref: "llm",
        mcp_server_refs: [],
      },
      {
        id: "micho-id",
        name: MICHO_PROFILE_NAME,
        agent_kind: "openhands",
        revision: 2,
        llm_profile_ref: "llm",
        mcp_server_refs: [],
      },
    ];
    expect(findMichoProfile(profiles)?.id).toBe("micho-id");
  });

  it("rejects a profile without an LLM reference", () => {
    expect(() => buildMichoProfileSaveInput(" ")).toThrow();
  });
  it("retains identity after rename instead of choosing a namesake", () => {
    const profiles = [
      { id: "bound", name: "my companion" },
      { id: "new", name: "micho" },
    ] as AgentProfileSummary[];
    expect(findMichoProfile(profiles, "bound")?.name).toBe("my companion");
    expect(findMichoProfile(profiles, "deleted")).toBeNull();
  });
});
