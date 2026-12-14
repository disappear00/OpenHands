import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { renderWithProviders } from "test-utils";
import { server } from "#/mocks/node";
import {
  getActiveBackend,
  getRegisteredBackends,
  getActiveSelection,
  setRegisteredBackends,
  setActiveSelection,
} from "#/api/backend-registry/active-store";
import {
  MEMORY_ADMIN_TOKEN_KEY,
  MEMORY_SERVICE_ENDPOINT,
  clearMemoryAdminSession,
} from "#/api/memory-service/memory-service.api";
import { MichoSessionsMenu } from "./micho-sessions-menu";
import { ConversationPanel } from "#/components/features/conversation-panel/conversation-panel";
import { I18nKey } from "#/i18n/declaration";
import { ActiveBackendProvider } from "#/contexts/active-backend-context";
import SettingsService from "#/api/settings-service/settings-service.api";
import { DEFAULT_SETTINGS } from "#/services/settings";
import { ChatInputProfileMenuContent } from "#/components/features/chat/components/chat-input-profile-picker";

const endpoint = `${new URL(MEMORY_SERVICE_ENDPOINT).origin}/api/agent-memory/v1`;
function fixture() {
  sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, "synthetic");
  const identity = {
    profileId: "micho-profile",
    backendId: getActiveBackend().backend.id,
    updatedAt: new Date().toISOString(),
  };
  const profile = {
    id: identity.profileId,
    name: "renamed-micho",
    agent_kind: "openhands",
    agent: "CodeActAgent",
    revision: 1,
    llm_profile_ref: "default",
    tools: null,
    public_skills: null,
    disabled_skills: [],
    tool_concurrency_limit: 1,
    persona: "Keep my character",
    mcp_server_refs: ["agent-memory"],
    secret_refs: [],
    integration_refs: [],
    condenser: null,
  };
  const conversation = (id: string, title: string, profileId: string) => ({
    id,
    title,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    execution_status: "finished",
    agent: {},
    workspace: { kind: "LocalWorkspace", working_dir: "/workspace" },
    launched_agent_profile: { agent_profile_id: profileId, revision: 1 },
  });
  let creates = 0;
  const createRequests: Record<string, unknown>[] = [];
  server.use(
    http.get(`${endpoint}/healthz`, () =>
      HttpResponse.json({ protocolVersion: 1 }),
    ),
    http.get(`${endpoint}/companion/identity`, () =>
      HttpResponse.json(identity),
    ),
    http.put(`${endpoint}/companion/identity`, () =>
      HttpResponse.json(identity),
    ),
    http.get("*/api/agent-profiles", () =>
      HttpResponse.json({ profiles: [profile], active_agent_profile_id: null }),
    ),
    http.get("*/api/agent-profiles/renamed-micho", () =>
      HttpResponse.json({ profile }),
    ),
    http.get("*/api/conversations/search", ({ request }) =>
      HttpResponse.json(
        new URL(request.url).searchParams.get("page_id")
          ? {
              items: [
                conversation("older", "Earlier Micho chat", identity.profileId),
              ],
              next_page_id: null,
            }
          : {
              items: [
                conversation(
                  "first",
                  "Original Micho chat",
                  identity.profileId,
                ),
                conversation("general", "General task", "default-profile"),
              ],
              next_page_id: "next",
            },
      ),
    ),
    http.post("*/api/conversations", async ({ request }) => {
      creates++;
      createRequests.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json(
        conversation(`new-${creates}`, "New chat", identity.profileId),
      );
    }),
  );
  return { creates: () => creates, createRequests };
}

describe("Micho session entry", () => {
  afterEach(() => {
    clearMemoryAdminSession();
    vi.restoreAllMocks();
  });

  it("shows only Micho's independent sessions on hover, loads older pages, and switches without creating a chat", async () => {
    const f = fixture();
    const navigate = vi.fn();
    renderWithProviders(
      <ActiveBackendProvider>
        <MichoSessionsMenu />
      </ActiveBackendProvider>,
      { navigation: { navigate } },
    );
    expect(
      screen.queryByRole("region", { name: I18nKey.MICHO$SESSIONS }),
    ).not.toBeInTheDocument();

    await userEvent.hover(
      screen.getByRole("button", { name: I18nKey.MICHO$SESSIONS }),
    );
    await screen.findByRole("link", { name: /Original Micho chat/ });
    expect(screen.queryByText("General task")).not.toBeInTheDocument();
    const layouts = screen.getByRole("button", {
      name: I18nKey.CONVERSATION_PANEL$LAYOUTS_HEADING,
    });
    await userEvent.click(layouts);
    expect(layouts).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(layouts);
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.CONVERSATION$LOAD_MORE }),
    );
    await screen.findByRole("link", { name: /Earlier Micho chat/ });
    await userEvent.click(
      screen.getByRole("link", { name: /Original Micho chat/ }),
    );

    expect(navigate).toHaveBeenCalledWith(
      `/conversations/first?backend=${encodeURIComponent(getActiveBackend().backend.id)}`,
      {
        replace: false,
      },
    );
    expect(f.creates()).toBe(0);
  });

  it("supports keyboard focus/Escape and touch-style click without creating sessions", async () => {
    const f = fixture();
    renderWithProviders(
      <ActiveBackendProvider>
        <MichoSessionsMenu />
      </ActiveBackendProvider>,
    );
    const button = screen.getByRole("button", { name: I18nKey.MICHO$SESSIONS });
    fireEvent.focus(button);
    await screen.findByRole("link", { name: /Original Micho chat/ });
    fireEvent.keyDown(button, { key: "Escape" });
    await waitFor(() =>
      expect(button).toHaveAttribute("aria-expanded", "false"),
    );
    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(f.creates()).toBe(0);
  });

  it("keeps Micho sessions out of the ordinary sidebar list without removing general chats", async () => {
    fixture();
    renderWithProviders(
      <ActiveBackendProvider>
        <ConversationPanel excludeMicho />
      </ActiveBackendProvider>,
    );

    await screen.findByText("General task");

    await waitFor(() =>
      expect(screen.queryByText("Original Micho chat")).not.toBeInTheDocument(),
    );
  });

  it("hides the bound Micho profile from the normal picker even after renaming it", async () => {
    fixture();
    server.use(
      http.get("*/api/agent-profiles", () =>
        HttpResponse.json({
          active_agent_profile_id: "micho-profile",
          profiles: [
            {
              id: "micho-profile",
              name: "renamed-micho",
              agent_kind: "openhands",
            },
            { id: "default-profile", name: "default", agent_kind: "openhands" },
          ],
        }),
      ),
    );
    renderWithProviders(
      <ActiveBackendProvider>
        <ul>
          <ChatInputProfileMenuContent onClose={() => {}} />
        </ul>
      </ActiveBackendProvider>,
    );

    expect(await screen.findByText("default")).toBeVisible();
    expect(screen.queryByText("renamed-micho")).not.toBeInTheDocument();
  });

  it("creates separate normal profile sessions on explicit new-chat actions even with emotional analysis disabled", async () => {
    const f = fixture();
    const navigate = vi.fn();
    vi.spyOn(SettingsService, "getSettings").mockResolvedValue({
      ...DEFAULT_SETTINGS,
      default_profile_migrated: true,
      agent_settings: {
        ...DEFAULT_SETTINGS.agent_settings,
        mcp_config: {
          "agent-memory": {
            transport: "stdio",
            command: "node",
            args: ["synthetic-memory"],
          },
        },
      },
    });
    renderWithProviders(
      <ActiveBackendProvider>
        <MichoSessionsMenu />
      </ActiveBackendProvider>,
      { navigation: { navigate } },
    );

    for (const count of [1, 2]) {
      await userEvent.hover(
        screen.getByRole("button", { name: I18nKey.MICHO$SESSIONS }),
      );
      expect(
        screen.getByRole("button", {
          name: I18nKey.CONVERSATION_PANEL$NEW_THREAD_FOLDER_ARIA,
        }),
      ).toBeInTheDocument();
      await userEvent.click(
        await screen.findByRole("button", { name: I18nKey.MICHO$NEW_CHAT }),
      );
      await waitFor(() =>
        expect(navigate).toHaveBeenCalledWith(`/conversations/new-${count}`),
      );
    }

    expect(f.creates()).toBe(2);
    expect(
      f.createRequests.every(
        (request) =>
          request.agent_profile_id === "micho-profile" &&
          !request.initial_message,
      ),
    ).toBe(true);
  });

  it("keeps old chats accessible after profile removal without substituting a same-name profile", async () => {
    fixture();
    server.use(
      http.get("*/api/agent-profiles", () =>
        HttpResponse.json({
          profiles: [
            { id: "namesake", name: "micho", agent_kind: "openhands" },
          ],
          active_agent_profile_id: null,
        }),
      ),
    );
    renderWithProviders(
      <ActiveBackendProvider>
        <MichoSessionsMenu />
      </ActiveBackendProvider>,
    );

    await userEvent.hover(
      screen.getByRole("button", { name: I18nKey.MICHO$SESSIONS }),
    );
    await screen.findByRole("link", { name: /Original Micho chat/ });

    await screen.findByText(I18nKey.MICHO$PROFILE_UNAVAILABLE);
    expect(
      screen.getByRole("button", { name: I18nKey.MICHO$NEW_CHAT }),
    ).toBeDisabled();
  });

  it("requires delete confirmation and cancels it when the backend connection changes", async () => {
    fixture();
    const backends = getRegisteredBackends(),
      selection = getActiveSelection();
    let deletes = 0;
    server.use(
      http.delete("*/api/conversations/:id", () => {
        deletes++;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderWithProviders(
      <ActiveBackendProvider>
        <MichoSessionsMenu />
      </ActiveBackendProvider>,
    );
    try {
      await userEvent.hover(
        screen.getByRole("button", { name: I18nKey.MICHO$SESSIONS }),
      );
      const row = await screen.findByRole("link", {
        name: /Original Micho chat/,
      });
      await userEvent.click(within(row).getByTestId("ellipsis-button"));
      await userEvent.click(await screen.findByTestId("delete-button"));
      await screen.findByRole("button", {
        name: I18nKey.ACTION$CONFIRM_DELETE,
      });
      expect(deletes).toBe(0);

      act(() => {
        const owner = getActiveBackend().backend;
        setRegisteredBackends([
          ...backends.filter((backend) => backend.id !== owner.id),
          { ...owner, connectionRevision: (owner.connectionRevision ?? 0) + 1 },
        ]);
      });

      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: I18nKey.ACTION$CONFIRM_DELETE }),
        ).not.toBeInTheDocument(),
      );
      expect(deletes).toBe(0);
    } finally {
      act(() => {
        setRegisteredBackends(backends);
        setActiveSelection(selection);
      });
    }
  });

  it("deletes only Micho sessions across all pages from the shared layout menu", async () => {
    fixture();
    const deleted: string[] = [];
    server.use(
      http.delete("*/api/conversations/:id", ({ params }) => {
        deleted.push(String(params.id));
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderWithProviders(
      <ActiveBackendProvider>
        <MichoSessionsMenu />
      </ActiveBackendProvider>,
    );

    await userEvent.hover(
      screen.getByRole("button", { name: I18nKey.MICHO$SESSIONS }),
    );
    await screen.findByRole("link", { name: /Original Micho chat/ });
    await userEvent.click(screen.getByTestId("conversation-layouts-toggle"));
    await userEvent.click(screen.getByTestId("delete-all-conversations"));
    const confirm = await screen.findByRole("button", {
      name: I18nKey.ACTION$CONFIRM_DELETE,
    });
    await waitFor(() => expect(confirm).toBeEnabled());
    await userEvent.click(confirm);

    await waitFor(() => expect(deleted.sort()).toEqual(["first", "older"]));
  });
});
