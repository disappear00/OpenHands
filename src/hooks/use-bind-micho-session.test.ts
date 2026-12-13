import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { server } from "#/mocks/node";
import {
  clearMemoryAdminSession,
  MEMORY_ADMIN_TOKEN_KEY,
  MEMORY_SERVICE_ENDPOINT,
} from "#/api/memory-service/memory-service.api";
import { getActiveBackend } from "#/api/backend-registry/active-store";
import { getMichoSessionBinding } from "./use-bind-micho-session";
import { useMichoConversation } from "./use-micho-conversation";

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

  it("restores a Micho chat's tools on ordinary navigation using role identity, without writing a session binding", async () => {
    sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, "synthetic-admin-token");
    const endpoint = `${new URL(MEMORY_SERVICE_ENDPOINT).origin}/api/agent-memory/v1`;
    const binding = {
      conversationId: "original-chat",
      profileId: "micho-profile",
      backendId: getActiveBackend().backend.id,
      updatedAt: "2026-12-13T12:00:00Z",
    };
    const profile = {
      id: binding.profileId,
      name: "micho",
      agent_kind: "openhands",
      llm_profile_ref: "micho-llm",
      tools: [{ name: "file_editor", params: {} }],
      public_skills: [],
      disabled_skills: [],
      tool_concurrency_limit: 1,
    };
    const commands: unknown[] = [];
    const identityWrites: unknown[] = [];
    let restored = false;
    server.use(
      http.get(`${endpoint}/healthz`, () =>
        HttpResponse.json({ protocolVersion: 1 }),
      ),
      http.get(`${endpoint}/companion/session`, () =>
        HttpResponse.json(binding),
      ),
      http.get(`${endpoint}/companion/identity`, () =>
        HttpResponse.json({
          profileId: binding.profileId,
          backendId: binding.backendId,
          updatedAt: binding.updatedAt,
        }),
      ),
      http.put(`${endpoint}/companion/identity`, async ({ request }) => {
        const value = await request.json();
        identityWrites.push(value);
        return HttpResponse.json(value);
      }),
      http.put(`${endpoint}/companion/session`, () =>
        HttpResponse.json(binding),
      ),
      http.get("*/api/agent-profiles", () =>
        HttpResponse.json({
          profiles: [profile],
          active_agent_profile_id: null,
        }),
      ),
      http.get("*/api/agent-profiles/default", () =>
        HttpResponse.json({
          profile: { ...profile, id: "default-id", name: "default" },
        }),
      ),
      http.get("*/api/agent-profiles/micho", () =>
        HttpResponse.json({ profile }),
      ),
      http.get("*/api/conversations/original-chat", () =>
        HttpResponse.json({
          id: binding.conversationId,
          execution_status: "finished",
          launched_agent_profile: { agent_profile_id: binding.profileId },
          agent: { tools: restored ? profile.tools : [] },
        }),
      ),
      http.post("*/api/agent-profiles/micho/materialize", () =>
        HttpResponse.json({
          valid: true,
          resolved_settings: { tools: profile.tools },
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
          commands.push(await request.json());
          restored = true;
          return HttpResponse.json({ success: true });
        },
      ),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { unmount } = renderHook(
      () =>
        useMichoConversation({
          id: binding.conversationId,
          launched_agent_profile: { agent_profile_id: binding.profileId },
        } as never),
      {
        wrapper: ({ children }) =>
          createElement(QueryClientProvider, { client }, children),
      },
    );
    try {
      await waitFor(() =>
        expect(commands).toEqual([
          {
            kind: "AgentCapabilitiesUpdate",
            agent_profile_id: binding.profileId,
            run: false,
          },
        ]),
      );
      expect(identityWrites).toEqual([
        {
          profileId: binding.profileId,
          backendId: binding.backendId,
          updatedAt: binding.updatedAt,
        },
      ]);
    } finally {
      unmount();
      client.clear();
      clearMemoryAdminSession();
    }
  });
});
