import { describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import type {
  AgentProfile,
  AgentProfileSaveInput,
} from "@openhands/typescript-client";
import { server } from "#/mocks/node";
import type { AgentProfileSummary } from "#/api/agent-profiles-service/agent-profiles-service.api";
import { getMichoUserPersona } from "@openhands/agent-memory";
import {
  buildMichoProfileSaveInput,
  findMichoProfile,
  MICHO_PERSONA,
  MICHO_PROFILE_NAME,
  ensureMichoProfile,
} from "./micho-profile";

describe("Micho profile definition", () => {
  it("keeps normal task tools available in a new Micho chat", () => {
    const profile = buildMichoProfileSaveInput("local-llm");
    expect(profile).toMatchObject({
      agent_kind: "openhands",
      llm_profile_ref: "local-llm",
      mcp_server_refs: ["agent-memory"],
      secret_refs: [],
      tools: null,
      condenser: {
        enabled: true,
        max_size: 80,
        max_tokens: 12000,
        keep_first: 0,
      },
    });
    expect(getMichoUserPersona(profile.persona)).toBe(MICHO_PERSONA);
  });

  it("uses default's selected tools and skills without replacing Micho's model or persona", async () => {
    const original: Extract<AgentProfile, { agent_kind: "openhands" }> = {
      id: "original-micho",
      name: "renamed-micho",
      revision: 1,
      agent_kind: "openhands",
      agent: "CodeActAgent",
      llm_profile_ref: "micho-model",
      persona: "My existing character",
      tools: [],
      public_skills: [],
      disabled_skills: [],
      mcp_server_refs: ["agent-memory", "custom-memory"],
      secret_refs: [],
      integration_refs: [],
      condenser: {
        condenser_kind: "llm_summarizing",
        enabled: true,
        max_size: 80,
      },
      system_message_suffix: "Keep my memory context",
      verification: {
        critic_enabled: false,
        critic_mode: "off",
        enable_iterative_refinement: false,
        critic_threshold: 0.5,
        max_refinement_iterations: 3,
        critic_server_url: null,
        critic_model_name: null,
      },
      tool_concurrency_limit: 1,
    };
    const defaults = {
      ...original,
      id: "default-id",
      name: "default",
      persona: "Not Micho",
      llm_profile_ref: "other-model",
      tools: [
        { name: "terminal", params: {} },
        { name: "file_editor", params: {} },
      ],
      public_skills: ["coding"],
      disabled_skills: ["disabled-user-skill"],
      tool_concurrency_limit: 4,
    };
    const writes: AgentProfileSaveInput[] = [];
    let current = original;
    server.use(
      http.get("*/api/agent-profiles", () =>
        HttpResponse.json({
          profiles: [original, defaults],
          active_agent_profile_id: defaults.id,
        }),
      ),
      http.get("*/api/agent-profiles/default", () =>
        HttpResponse.json({ profile: defaults }),
      ),
      http.get("*/api/agent-profiles/renamed-micho", () =>
        HttpResponse.json({ profile: current }),
      ),
      http.post("*/api/agent-profiles/renamed-micho", async ({ request }) => {
        const input = (await request.json()) as AgentProfileSaveInput;
        writes.push(input);
        current = { ...current, ...input } as typeof original;
        return HttpResponse.json({ name: original.name, message: "saved" });
      }),
    );

    const result = await ensureMichoProfile(original.id!);

    expect(result.id).toBe(original.id);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      tools: defaults.tools,
      public_skills: defaults.public_skills,
      disabled_skills: defaults.disabled_skills,
      tool_concurrency_limit: 4,
      llm_profile_ref: original.llm_profile_ref,
      persona: original.persona,
      mcp_server_refs: original.mcp_server_refs,
      condenser: original.condenser,
    });
    if (writes[0].agent_kind !== "openhands")
      throw new Error("Expected an OpenHands profile.");
    expect(writes[0].system_message_suffix).toContain("Keep my memory context");
    expect(writes[0].system_message_suffix).toContain("agentName");
    await ensureMichoProfile(original.id!);
    expect(writes).toHaveLength(1);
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
