import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "#/mocks/node";
import { synchronizeMichoConversationCapabilities } from "./micho-capabilities.api";

describe("Micho conversation capabilities", () => {
  it("reopens an already-capable published-server chat without mistaking its built-in switch tool for a missing task tool", async () => {
    server.use(
      http.get("*/api/conversations/normal-chat", () =>
        HttpResponse.json({
          id: "normal-chat",
          execution_status: "running",
          launched_agent_profile: { agent_profile_id: "micho-id" },
          agent: {
            tools: [{ name: "file_editor", params: {} }],
            include_default_tools: ["SwitchLLMTool"],
          },
        }),
      ),
      http.post("*/api/agent-profiles/micho/materialize", () =>
        HttpResponse.json({
          valid: true,
          resolved_settings: {
            tools: [
              { name: "file_editor", params: {} },
              { name: "switch_llm", params: {} },
            ],
          },
        }),
      ),
      http.get("*/server_info", () => HttpResponse.json({ capabilities: [] })),
    );
    await expect(
      synchronizeMichoConversationCapabilities(
        "normal-chat",
        "micho-id",
        "micho",
        () => {},
      ),
    ).resolves.toBeUndefined();
  });
  it("updates the original chat without a user turn or model run and validates the applied tools", async () => {
    const tools = [
      { name: "terminal", params: {} },
      { name: "file_editor", params: {} },
    ];
    let applied = false;
    const writes: unknown[] = [];
    server.use(
      http.get("*/api/conversations/original-chat", () =>
        HttpResponse.json({
          id: "original-chat",
          execution_status: "finished",
          agent: { persona: "Keep my character", tools: applied ? tools : [] },
          launched_agent_profile: { agent_profile_id: "micho-id" },
        }),
      ),
      http.post("*/api/agent-profiles/micho/materialize", () =>
        HttpResponse.json({
          valid: true,
          resolved_settings: {
            tools: [...tools, { name: "switch_llm", params: {} }],
          },
          resolved_agent_tools: tools,
        }),
      ),
      http.get("*/server_info", () =>
        HttpResponse.json({
          capabilities: ["conversation_capability_updates_v1"],
        }),
      ),
      http.post(
        "*/api/conversations/original-chat/events",
        async ({ request }) => {
          writes.push(await request.json());
          applied = true;
          return HttpResponse.json({ success: true });
        },
      ),
    );

    await synchronizeMichoConversationCapabilities(
      "original-chat",
      "micho-id",
      "micho",
      () => {},
    );

    expect(writes).toEqual([
      {
        kind: "AgentCapabilitiesUpdate",
        agent_profile_id: "micho-id",
        run: false,
      },
    ]);
  });

  it("does not fabricate successful recovery on an older server or a foreign-profile chat", async () => {
    let profileId = "micho-id";
    const writes: unknown[] = [];
    server.use(
      http.get("*/api/conversations/original-chat", () =>
        HttpResponse.json({
          id: "original-chat",
          execution_status: "finished",
          agent: { tools: [] },
          launched_agent_profile: { agent_profile_id: profileId },
        }),
      ),
      http.post("*/api/agent-profiles/micho/materialize", () =>
        HttpResponse.json({
          valid: true,
          resolved_settings: { tools: [{ name: "file_editor", params: {} }] },
        }),
      ),
      http.get("*/server_info", () => HttpResponse.json({ capabilities: [] })),
      http.post(
        "*/api/conversations/original-chat/events",
        async ({ request }) => {
          writes.push(await request.json());
          return HttpResponse.json({ success: true });
        },
      ),
    );

    await expect(
      synchronizeMichoConversationCapabilities(
        "original-chat",
        "micho-id",
        "micho",
        () => {},
      ),
    ).rejects.toThrow("Agent Server");
    profileId = "another-agent";
    await expect(
      synchronizeMichoConversationCapabilities(
        "original-chat",
        "micho-id",
        "micho",
        () => {},
      ),
    ).rejects.toThrow("profile");
    expect(writes).toEqual([]);
  });
});
