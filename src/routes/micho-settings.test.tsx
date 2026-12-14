import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentProfile,
  AgentProfileSaveInput,
} from "@openhands/typescript-client";
import {
  getMichoUserPersona,
  MICHO_RELATIONSHIP_DIMENSIONS,
  type CompanionSettings,
  type MichoIdentity,
} from "@openhands/agent-memory";
import { MICHO_PERSONA } from "#/utils/micho-profile";
import { server } from "#/mocks/node";
import {
  MEMORY_ADMIN_TOKEN_KEY,
  MEMORY_SERVICE_ENDPOINT,
  getMemoryServiceClient,
  clearMemoryAdminSession,
} from "#/api/memory-service/memory-service.api";
import { I18nKey } from "#/i18n/declaration";
import MichoSettings from "./micho-settings";
import MichoCareNotifications from "#/components/features/micho/micho-care-notifications";
import { MichoBranchBindingNotice } from "#/components/features/micho/micho-branch-binding-notice";
import { ActiveBackendProvider } from "#/contexts/active-backend-context";
import {
  getActiveSelection,
  getRegisteredBackends,
  setActiveSelection,
  setRegisteredBackends,
  getActiveBackend,
} from "#/api/backend-registry/active-store";
import {
  LAST_CONVERSATION_STORAGE_KEY,
  setLastConversationId,
} from "#/api/backend-registry/last-conversation-store";
import { NavigationProvider } from "#/context/navigation-context";

const endpoint = `${new URL(MEMORY_SERVICE_ENDPOINT).origin}/api/agent-memory/v1`;
function renderSettings(child = <MichoSettings />) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <ActiveBackendProvider>{child}</ActiveBackendProvider>
      </QueryClientProvider>,
    ),
  };
}

function installMemoryFixture() {
  sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, "synthetic-admin-token");
  let settings: CompanionSettings = {
    analysisEnabled: false,
    proactiveContactEnabled: false,
    timeZone: "UTC",
  };
  const writes: CompanionSettings[] = [];
  const binding = {
    conversationId: "micho-chat",
    profileId: "synthetic-micho",
    backendId: getActiveBackend().backend.id,
    updatedAt: "2026-12-12T14:00:00Z",
  };
  const state = {
    closeness: 30,
    dimensions: Object.fromEntries(
      MICHO_RELATIONSHIP_DIMENSIONS.map((key) => [key, 30]),
    ),
    revision: 1,
    contactPaused: false,
    nextEligibleAt: null,
    lastDirectInteractionAt: null,
    updatedAt: null,
  };
  const timeline: unknown[] = [];
  let identity: MichoIdentity | null = null;
  let createdProfile: AgentProfile | null = null;
  server.use(
    http.get("*/api/agent-profiles", () =>
      HttpResponse.json({
        profiles: createdProfile ? [createdProfile] : [],
        active_agent_profile_id: null,
      }),
    ),
    http.get("*/api/agent-profiles/default", () =>
      HttpResponse.json({
        profile: {
          id: "default-profile",
          name: "default",
          agent_kind: "openhands",
          llm_profile_ref: "synthetic-model",
          tools: [],
          public_skills: [],
          disabled_skills: [],
          tool_concurrency_limit: 2,
        },
      }),
    ),
    http.get("*/api/profiles", () =>
      HttpResponse.json({
        profiles: [{ name: "synthetic-model" }],
        active_profile: "synthetic-model",
      }),
    ),
    http.post("*/api/agent-profiles/micho", async ({ request }) => {
      createdProfile = {
        ...((await request.json()) as AgentProfileSaveInput),
        id: "synthetic-micho",
        name: "micho",
        revision: 1,
        schema_version: 1,
      } as AgentProfile;
      return HttpResponse.json({
        id: createdProfile.id,
        name: createdProfile.name,
        revision: 1,
      });
    }),
    http.get("*/api/agent-profiles/micho", () =>
      createdProfile
        ? HttpResponse.json({ profile: createdProfile })
        : HttpResponse.json({}, { status: 404 }),
    ),
    http.get(`${endpoint}/companion/identity`, () =>
      HttpResponse.json(identity),
    ),
    http.put(`${endpoint}/companion/identity`, async ({ request }) => {
      identity = (await request.json()) as MichoIdentity;
      return HttpResponse.json(identity);
    }),
    http.get(`${endpoint}/healthz`, () =>
      HttpResponse.json({ protocolVersion: 1 }),
    ),
    http.get(`${endpoint}/companion/settings`, () =>
      HttpResponse.json(settings),
    ),
    http.put(`${endpoint}/companion/settings`, async ({ request }) => {
      settings = (await request.json()) as CompanionSettings;
      writes.push(settings);
      return HttpResponse.json(settings);
    }),
    http.get(`${endpoint}/companion/session`, () => HttpResponse.json(null)),
    http.get(`${endpoint}/companion/personality`, () =>
      HttpResponse.json({ binding, state, timeline }),
    ),
  );
  return {
    writes,
    state,
    timeline,
    enable: () => {
      settings = {
        ...settings,
        analysisEnabled: true,
        proactiveContactEnabled: true,
      };
    },
  };
}

function installPersonaFixture() {
  const memory = installMemoryFixture();
  let profile = {
    id: "synthetic-micho",
    name: "micho",
    revision: 1,
    schema_version: 1,
    agent_kind: "openhands",
    agent: "CodeActAgent",
    llm_profile_ref: "existing-llm",
    persona: "Existing custom persona",
    system_message_suffix: "Legacy custom suffix",
    tools: [],
    mcp_server_refs: ["existing-mcp"],
    secret_refs: [],
    integration_refs: [],
    public_skills: [],
    disabled_skills: ["existing-skill"],
    tool_concurrency_limit: 2,
    condenser: null,
    verification: {
      critic_enabled: false,
      critic_mode: "off",
      enable_iterative_refinement: false,
      critic_threshold: 0.5,
      max_refinement_iterations: 3,
      critic_server_url: null,
      critic_model_name: null,
    },
  } as AgentProfile;
  let failRead = false,
    failSave = false;
  const saves: AgentProfileSaveInput[] = [];
  server.use(
    http.get("*/api/agent-profiles", () =>
      HttpResponse.json({
        profiles: [{ ...profile }],
        active_agent_profile_id: null,
      }),
    ),
    http.get("*/api/agent-profiles/micho", () =>
      failRead
        ? HttpResponse.json({}, { status: 503 })
        : HttpResponse.json({ profile }),
    ),
    http.post("*/api/agent-profiles/micho", async ({ request }) => {
      const input = (await request.json()) as AgentProfileSaveInput;
      saves.push(input);
      if (failSave) return HttpResponse.json({}, { status: 503 });
      profile = {
        ...profile,
        ...input,
        revision: profile.revision + 1,
      } as AgentProfile;
      return HttpResponse.json({
        id: profile.id,
        name: profile.name,
        revision: profile.revision,
        message: "saved",
      });
    }),
  );
  return {
    ...memory,
    saves,
    setFailRead: (value: boolean) => {
      failRead = value;
    },
    setFailSave: (value: boolean) => {
      failSave = value;
    },
    changeModel: () => {
      profile = {
        ...profile,
        llm_profile_ref: "externally-updated-llm",
      } as AgentProfile;
    },
    replaceProfile: () => {
      profile = { ...profile, id: "replacement" };
    },
  };
}

describe("Micho settings page", () => {
  afterEach(() => {
    clearMemoryAdminSession();
    localStorage.removeItem(LAST_CONVERSATION_STORAGE_KEY);
  });

  it("offers profile setup without a duplicate new Micho conversation action", async () => {
    installMemoryFixture();
    renderSettings();

    expect(
      await screen.findByRole("button", { name: "MEMORY$MICHO_PROFILE_SETUP" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "MICHO$NEW_CHAT" }),
    ).not.toBeInTheDocument();
  });

  it("shows no initial cooldown rather than a permanent pause or unscheduled care", async () => {
    const f = installMemoryFixture();
    f.enable();
    f.state.contactPaused = true;

    renderSettings();

    await screen.findByText(/MICHO\$NO_COOLDOWN/);
    expect(screen.queryByText(/MICHO\$CARE_DISABLED/)).not.toBeInTheDocument();
  });

  it("shows the future cooldown even if a legacy state retains its pause flag", async () => {
    const f = installMemoryFixture();
    f.enable();
    f.state.contactPaused = true;
    const next = new Date(Date.now() + 24 * 3600000).toISOString();
    Object.assign(f.state, { nextEligibleAt: next });
    renderSettings();
    const formatted = new Intl.DateTimeFormat(undefined, {
      timeZone: "UTC",
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(next));
    await screen.findByText((text) => text.includes(formatted));
    expect(screen.queryByText(/MICHO\$NO_COOLDOWN/)).not.toBeInTheDocument();
  });

  it("applies the saved persona to the last-viewed Micho chat without creating chat turns or treating a legacy binding as the active chat", async () => {
    const f = installPersonaFixture();
    const backendId = getActiveBackend().backend.id;
    setLastConversationId(backendId, null, "micho-branch");
    const applied = new Map<string, string>();
    const commands: {
      id: string;
      body: { kind: string; persona: string; run: boolean; role?: string };
    }[] = [];
    server.use(
      http.get(`${endpoint}/companion/session`, () =>
        HttpResponse.json({
          conversationId: "micho-chat",
          profileId: "synthetic-micho",
          backendId,
          updatedAt: "2026-12-13T01:00:00Z",
        }),
      ),
      http.get("*/server_info", () =>
        HttpResponse.json({
          version: "1.66.0",
          capabilities: ["conversation_persona_updates_v1"],
        }),
      ),
      http.get("*/api/conversations/:conversationId", ({ params }) =>
        HttpResponse.json({
          id: params.conversationId,
          launched_agent_profile: {
            agent_profile_id: "synthetic-micho",
            revision: 1,
          },
          agent: {
            persona:
              applied.get(String(params.conversationId)) ?? "Old persona",
          },
        }),
      ),
      http.post(
        "*/api/conversations/:conversationId/events",
        async ({ params, request }) => {
          const body =
            (await request.json()) as (typeof commands)[number]["body"];
          commands.push({ id: String(params.conversationId), body });
          applied.set(String(params.conversationId), body.persona);
          return HttpResponse.json({ success: true });
        },
      ),
    );
    renderSettings();
    const persona = await screen.findByRole("textbox", {
      name: I18nKey.MICHO$PERSONA_PROMPT,
    });
    fireEvent.change(persona, {
      target: { value: "A fictional human librarian called Mira." },
    });
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.MICHO$SAVE_PERSONA }),
    );
    await screen.findByText(I18nKey.MICHO$PERSONA_SAVED);
    expect(commands.map((command) => command.id)).toEqual(["micho-branch"]);
    if (f.saves[0].agent_kind !== "openhands")
      throw new Error("Expected an OpenHands profile save.");
    const savedPersona = f.saves[0].persona;
    expect(
      commands.every(
        (command) =>
          command.body.persona === savedPersona &&
          command.body.kind === "PersonaUpdate" &&
          command.body.run === false &&
          command.body.role === undefined,
      ),
    ).toBe(true);
    expect(f.writes).toHaveLength(0);
  });

  it("keeps a persona draft when applying fails and retries the saved persona without another profile overwrite", async () => {
    const f = installPersonaFixture();
    const backendId = getActiveBackend().backend.id;
    setLastConversationId(backendId, null, "micho-chat");
    let busy = true,
      applied = "Old persona",
      commands = 0;
    server.use(
      http.get(`${endpoint}/companion/session`, () =>
        HttpResponse.json({
          conversationId: "micho-chat",
          profileId: "synthetic-micho",
          backendId,
          updatedAt: "2026-12-13T01:00:00Z",
        }),
      ),
      http.get("*/server_info", () =>
        HttpResponse.json({
          version: "1.66.0",
          capabilities: ["conversation_persona_updates_v1"],
        }),
      ),
      http.get("*/api/conversations/micho-chat", () =>
        HttpResponse.json({
          id: "micho-chat",
          launched_agent_profile: {
            agent_profile_id: "synthetic-micho",
            revision: 1,
          },
          agent: { persona: applied },
        }),
      ),
      http.post(
        "*/api/conversations/micho-chat/events",
        async ({ request }) => {
          commands++;
          if (busy) return HttpResponse.json({}, { status: 409 });
          applied = ((await request.json()) as { persona: string }).persona;
          return HttpResponse.json({ success: true });
        },
      ),
    );
    renderSettings();
    const persona = await screen.findByRole("textbox", {
      name: I18nKey.MICHO$PERSONA_PROMPT,
    });
    fireEvent.change(persona, {
      target: { value: "Keep this character even if the chat is busy." },
    });
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.MICHO$SAVE_PERSONA }),
    );
    await screen.findByText(I18nKey.MICHO$PERSONA_APPLY_FAILED);
    expect(persona).toHaveValue(
      "Keep this character even if the chat is busy.",
    );
    busy = false;
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.MICHO$APPLY_SAVED_PERSONA }),
    );
    await screen.findByText(I18nKey.MICHO$PERSONA_SAVED);
    expect(commands).toBe(2);
    expect(f.saves).toHaveLength(1);
    if (f.saves[0].agent_kind !== "openhands")
      throw new Error("Expected an OpenHands profile save.");
    expect(applied).toBe(f.saves[0].persona);
  });

  it.each([
    { supports: false, profileId: "synthetic-micho" },
    { supports: true, profileId: "changed-agent" },
  ])(
    "reports unsupported updates and leaves a foreign last-viewed chat alone: %j",
    async ({ supports, profileId }) => {
      const f = installPersonaFixture();
      const backendId = getActiveBackend().backend.id;
      setLastConversationId(backendId, null, "micho-chat");
      let commands = 0;
      server.use(
        http.get(`${endpoint}/companion/session`, () =>
          HttpResponse.json({
            conversationId: "micho-chat",
            profileId: "synthetic-micho",
            backendId,
            updatedAt: "2026-12-13T01:00:00Z",
          }),
        ),
        http.get("*/server_info", () =>
          HttpResponse.json({
            version: "1.66.0",
            capabilities: supports ? ["conversation_persona_updates_v1"] : [],
          }),
        ),
        http.get("*/api/conversations/micho-chat", () =>
          HttpResponse.json({
            id: "micho-chat",
            launched_agent_profile: {
              agent_profile_id: profileId,
              revision: 1,
            },
            agent: { persona: "Old persona" },
          }),
        ),
        http.post("*/api/conversations/micho-chat/events", () => {
          commands++;
          return HttpResponse.json({ success: true });
        }),
      );
      renderSettings();
      const persona = await screen.findByRole("textbox", {
        name: I18nKey.MICHO$PERSONA_PROMPT,
      });
      fireEvent.change(persona, {
        target: { value: "Keep this pending character." },
      });
      await userEvent.click(
        screen.getByRole("button", { name: I18nKey.MICHO$SAVE_PERSONA }),
      );
      await screen.findByText(
        profileId === "synthetic-micho"
          ? I18nKey.MICHO$PERSONA_APPLY_FAILED
          : I18nKey.MICHO$PERSONA_SAVED,
      );
      expect(commands).toBe(0);
      expect(f.saves).toHaveLength(1);
      expect(persona).toHaveValue("Keep this pending character.");
    },
  );

  it("adopts an existing verified Micho branch on demand and retries migration without forking again", async () => {
    const f = installMemoryFixture();
    let binding = {
      conversationId: "micho-chat",
      profileId: "synthetic-micho",
      backendId: getActiveBackend().backend.id,
      updatedAt: "2026-12-13T01:00:00Z",
    };
    let fail = true,
      writes = 0,
      forks = 0;
    server.use(
      http.get(`${endpoint}/companion/session`, () =>
        HttpResponse.json(binding),
      ),
      http.post(
        `${endpoint}/companion/session/migrate`,
        async ({ request }) => {
          writes++;
          if (fail) return HttpResponse.json({}, { status: 503 });
          binding = ((await request.json()) as { to: typeof binding }).to;
          return HttpResponse.json(binding);
        },
      ),
      http.get("*/api/conversations/micho-branch", () =>
        HttpResponse.json({
          id: "micho-branch",
          launched_agent_profile: {
            agent_profile_id: "synthetic-micho",
            revision: 1,
          },
        }),
      ),
      http.get("*/api/conversations/micho-chat/events/search", () =>
        HttpResponse.json({
          items: [{ id: "shared-root", kind: "SystemPromptEvent" }],
        }),
      ),
      http.get("*/api/conversations/micho-branch/events/shared-root", () =>
        HttpResponse.json({ id: "shared-root", kind: "SystemPromptEvent" }),
      ),
      http.post("*/api/conversations/:id/fork", () => {
        forks++;
        return HttpResponse.json({});
      }),
    );
    renderSettings(
      <MichoBranchBindingNotice
        conversation={
          {
            id: "micho-branch",
            launched_agent_profile: {
              agent_profile_id: "synthetic-micho",
              revision: 1,
            },
          } as never
        }
      />,
    );
    await userEvent.click(
      await screen.findByRole("button", { name: I18nKey.MICHO$USE_BRANCH }),
    );
    await screen.findByText(I18nKey.MICHO$BRANCH_MIGRATION_FAILED);
    expect(binding.conversationId).toBe("micho-chat");
    fail = false;
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.MICHO$USE_BRANCH }),
    );
    await waitFor(() => expect(binding.conversationId).toBe("micho-branch"));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: I18nKey.MICHO$USE_BRANCH }),
      ).not.toBeInTheDocument(),
    );
    expect(writes).toBe(2);
    expect(forks).toBe(0);
    expect(f.state.closeness).toBe(30);
  });

  it("rejects adoption of an unrelated same-profile conversation without changing the binding", async () => {
    installMemoryFixture();
    const binding = {
      conversationId: "micho-chat",
      profileId: "synthetic-micho",
      backendId: getActiveBackend().backend.id,
      updatedAt: "2026-12-13T01:00:00Z",
    };
    let writes = 0;
    server.use(
      http.get(`${endpoint}/companion/session`, () =>
        HttpResponse.json(binding),
      ),
      http.get("*/api/conversations/unrelated", () =>
        HttpResponse.json({
          id: "unrelated",
          launched_agent_profile: {
            agent_profile_id: "synthetic-micho",
            revision: 1,
          },
        }),
      ),
      http.get("*/api/conversations/micho-chat/events/search", () =>
        HttpResponse.json({
          items: [{ id: "shared-root", kind: "SystemPromptEvent" }],
        }),
      ),
      http.get("*/api/conversations/unrelated/events/shared-root", () =>
        HttpResponse.json({}, { status: 404 }),
      ),
      http.post(`${endpoint}/companion/session/migrate`, () => {
        writes++;
        return HttpResponse.json({});
      }),
    );
    renderSettings(
      <MichoBranchBindingNotice
        conversation={
          {
            id: "unrelated",
            launched_agent_profile: {
              agent_profile_id: "synthetic-micho",
              revision: 1,
            },
          } as never
        }
      />,
    );
    await userEvent.click(
      await screen.findByRole("button", { name: I18nKey.MICHO$USE_BRANCH }),
    );
    await screen.findByText(I18nKey.MICHO$BRANCH_MIGRATION_FAILED);
    expect(writes).toBe(0);
    expect(
      screen.getByRole("button", { name: I18nKey.MICHO$USE_BRANCH }),
    ).toBeEnabled();
  });

  it.each([
    { readOnly: true, profileId: "synthetic-micho" },
    { readOnly: false, profileId: "other-agent" },
  ])(
    "does not offer branch adoption for read-only or other-agent chats: %j",
    async ({ readOnly, profileId }) => {
      installMemoryFixture();
      server.use(
        http.get(`${endpoint}/companion/session`, () =>
          HttpResponse.json({
            conversationId: "micho-chat",
            profileId: "synthetic-micho",
            backendId: getActiveBackend().backend.id,
            updatedAt: "2026-12-13T01:00:00Z",
          }),
        ),
      );
      const view = renderSettings(
        <MichoBranchBindingNotice
          conversation={
            {
              id: "branch",
              launched_agent_profile: {
                agent_profile_id: "synthetic-micho",
                revision: 1,
              },
            } as never
          }
        />,
      );
      await screen.findByRole("button", { name: I18nKey.MICHO$USE_BRANCH });
      view.rerender(
        <QueryClientProvider client={view.queryClient}>
          <MichoBranchBindingNotice
            readOnly={readOnly}
            conversation={
              {
                id: "branch",
                launched_agent_profile: {
                  agent_profile_id: profileId,
                  revision: 1,
                },
              } as never
            }
          />
        </QueryClientProvider>,
      );
      expect(
        screen.queryByRole("button", { name: I18nKey.MICHO$USE_BRANCH }),
      ).not.toBeInTheDocument();
    },
  );

  it("explicitly sets closeness without saving settings or changing the chat binding", async () => {
    const f = installMemoryFixture();
    const edits: unknown[] = [];
    server.use(
      http.put(
        `${endpoint}/companion/personality/closeness`,
        async ({ request }) => {
          const input = (await request.json()) as {
            score: number;
            binding: { conversationId: string };
            expectedRevision: number;
          };
          edits.push(input);
          f.state.closeness = input.score;
          f.state.dimensions = Object.fromEntries(
            MICHO_RELATIONSHIP_DIMENSIONS.map((key) => [key, input.score]),
          );
          f.state.revision++;
          return HttpResponse.json(f.state);
        },
      ),
    );
    renderSettings();
    await userEvent.click(
      await screen.findByRole("button", { name: I18nKey.MICHO$SET_CLOSENESS }),
    );
    const form = screen.getByRole("form", {
      name: I18nKey.MICHO$SET_CLOSENESS,
    });
    fireEvent.change(within(form).getByRole("spinbutton"), {
      target: { value: "60" },
    });
    await userEvent.click(
      within(form).getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("progressbar", { name: I18nKey.MICHO$CLOSENESS }),
      ).toHaveAttribute("value", "60"),
    );
    expect(edits).toEqual([
      expect.objectContaining({
        score: 60,
        expectedRevision: 1,
        binding: expect.objectContaining({ conversationId: "micho-chat" }),
      }),
    ]);
    expect(f.writes).toHaveLength(0);
  });

  it("retains a failed score draft for retry and can cancel without a write", async () => {
    const f = installMemoryFixture();
    let fail = true,
      writes = 0;
    server.use(
      http.put(`${endpoint}/companion/personality/closeness`, async () => {
        writes++;
        if (fail) return HttpResponse.json({}, { status: 409 });
        f.state.closeness = 72;
        f.state.dimensions = Object.fromEntries(
          MICHO_RELATIONSHIP_DIMENSIONS.map((key) => [key, 72]),
        );
        f.state.revision++;
        return HttpResponse.json(f.state);
      }),
    );
    renderSettings();
    await userEvent.click(
      await screen.findByRole("button", { name: I18nKey.MICHO$SET_CLOSENESS }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.BUTTON$CANCEL }),
    );
    expect(writes).toBe(0);
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.MICHO$SET_CLOSENESS }),
    );
    const form = screen.getByRole("form", {
      name: I18nKey.MICHO$SET_CLOSENESS,
    });
    const input = within(form).getByRole("spinbutton");
    fireEvent.change(input, { target: { value: "72" } });
    await userEvent.click(
      within(form).getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await screen.findByText(I18nKey.MICHO$CLOSENESS_SAVE_FAILED);
    expect(input).toHaveValue(72);
    fail = false;
    await userEvent.click(
      within(form).getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("progressbar", { name: I18nKey.MICHO$CLOSENESS }),
      ).toHaveAttribute("value", "72"),
    );
    await waitFor(() =>
      expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument(),
    );
    expect(writes).toBe(2);
  });

  it("has one linked reply opt-in and enables platform memory without a model-analysis switch", async () => {
    const f = installMemoryFixture();
    const platformWrites: unknown[] = [];
    server.use(
      http.patch("*/api/settings", async ({ request }) => {
        platformWrites.push(await request.json());
        return HttpResponse.json({ success: true });
      }),
    );
    renderSettings();
    const analysis = await screen.findByRole("checkbox", {
      name: I18nKey.MEMORY$MICHO_ANALYSIS,
    });
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    const care = screen.getByRole("checkbox", {
      name: I18nKey.MEMORY$MICHO_PROACTIVE,
    });
    expect(care).toBeDisabled();
    await userEvent.click(analysis);
    await waitFor(() => expect(care).toBeEnabled());
    expect(platformWrites[0]).toMatchObject({
      agent_settings_diff: { agent_context: { load_memory: true } },
    });
    await userEvent.click(care);
    await waitFor(() =>
      expect(f.writes.at(-1)?.proactiveContactEnabled).toBe(true),
    );
    expect(care).toBeChecked();
    expect(f.writes.at(-1)).not.toHaveProperty("inlineCompanionEnabled");
    expect(f.writes.at(-1)).not.toHaveProperty("modelAnalysisEnabled");
    await userEvent.click(analysis);
    await waitFor(() => expect(f.writes.at(-1)?.analysisEnabled).toBe(false));
    expect(care).toBeDisabled();
  });

  it("shows read-only closeness and editable anchor descriptions without fixed limits or keyword editors", async () => {
    const f = installMemoryFixture();
    renderSettings();
    expect(
      await screen.findByRole("progressbar", { name: I18nKey.MICHO$CLOSENESS }),
    ).toHaveAttribute("value", "30");
    expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
    expect(screen.getAllByRole("textbox")).toHaveLength(4);
    fireEvent.change(
      screen.getByRole("textbox", { name: I18nKey.AUTOMATIONS$TIMEZONE }),
      { target: { value: "Asia/Shanghai" } },
    );
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await screen.findByText(I18nKey.SETTINGS$SAVED);
    expect(f.writes[0]).toMatchObject({
      analysisEnabled: false,
      proactiveContactEnabled: false,
      timeZone: "Asia/Shanghai",
    });
    expect(f.writes[0].closenessAnchors?.map((anchor) => anchor.score)).toEqual(
      [30, 60, 90],
    );
  });

  it("validates timezone and preserves a failed timezone draft for retry", async () => {
    const f = installMemoryFixture();
    renderSettings();
    const input = await screen.findByRole("textbox", {
      name: I18nKey.AUTOMATIONS$TIMEZONE,
    });
    fireEvent.change(input, { target: { value: "invalid-zone" } });
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      I18nKey.MICHO$TIMEZONE_INVALID,
    );
    expect(f.writes).toHaveLength(0);
    fireEvent.change(input, { target: { value: "Asia/Shanghai" } });
    let fail = true;
    server.use(
      http.put(`${endpoint}/companion/settings`, async ({ request }) =>
        fail
          ? HttpResponse.json({}, { status: 503 })
          : HttpResponse.json(await request.json()),
      ),
    );
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await screen.findByRole("alert");
    expect(input).toHaveValue("Asia/Shanghai");
    fail = false;
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await screen.findByText(I18nKey.SETTINGS$SAVED);
  });

  it("edits anchor descriptions without changing scores or permissions, and preserves drafts across toggle saves", async () => {
    const f = installMemoryFixture();
    renderSettings();
    const anchor = await screen.findByRole("textbox", {
      name: `${I18nKey.MICHO$CLOSENESS_ANCHOR} 60`,
    });
    fireEvent.change(anchor, {
      target: { value: "Like an equal friend; do not assume personal facts." },
    });
    await userEvent.click(
      screen.getByRole("checkbox", { name: I18nKey.MEMORY$MICHO_ANALYSIS }),
    );
    await waitFor(() => expect(f.writes[0]?.analysisEnabled).toBe(true));
    expect(anchor).toHaveValue(
      "Like an equal friend; do not assume personal facts.",
    );
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await screen.findByText(I18nKey.SETTINGS$SAVED);
    expect(
      f.writes.at(-1)?.closenessAnchors?.find((value) => value.score === 60)
        ?.description,
    ).toBe("Like an equal friend; do not assume personal facts.");
    expect(f.writes.at(-1)?.proactiveContactEnabled).toBe(false);
    expect(f.state.closeness).toBe(30);
  });

  it("rejects blank anchor descriptions and preserves a failed custom anchor draft for retry", async () => {
    const f = installMemoryFixture();
    renderSettings();
    const anchor = await screen.findByRole("textbox", {
      name: `${I18nKey.MICHO$CLOSENESS_ANCHOR} 30`,
    });
    fireEvent.change(anchor, { target: { value: " " } });
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      I18nKey.MICHO$CLOSENESS_ANCHORS_INVALID,
    );
    expect(f.writes).toHaveLength(0);
    fireEvent.change(anchor, {
      target: { value: "Respectful distance, without assuming familiarity." },
    });
    let fail = true;
    server.use(
      http.put(`${endpoint}/companion/settings`, async ({ request }) =>
        fail
          ? HttpResponse.json({}, { status: 503 })
          : HttpResponse.json(await request.json()),
      ),
    );
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await screen.findByRole("alert");
    expect(anchor).toHaveValue(
      "Respectful distance, without assuming familiarity.",
    );
    fail = false;
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await screen.findByText(I18nKey.SETTINGS$SAVED);
  });

  it("edits only the user persona, preserves other profile settings, and reloads without exposing internal rules", async () => {
    const f = installPersonaFixture();
    const { unmount } = renderSettings();
    const persona = await screen.findByRole("textbox", {
      name: I18nKey.MICHO$PERSONA_PROMPT,
    });
    expect(
      screen.queryByRole("textbox", { name: I18nKey.MICHO$PERSONA_SUFFIX }),
    ).not.toBeInTheDocument();
    fireEvent.change(persona, { target: { value: "Be playful and concise." } });
    f.changeModel();
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.MICHO$SAVE_PERSONA }),
    );
    await screen.findByText(I18nKey.MICHO$PERSONA_SAVED);
    const saved = f.saves[0];
    if (saved.agent_kind !== "openhands")
      throw new Error("Expected OpenHands profile");
    expect(getMichoUserPersona(saved.persona)).toBe("Be playful and concise.");
    expect(saved.persona).not.toBe("Be playful and concise.");
    expect(saved.system_message_suffix).not.toBe("Legacy custom suffix");
    expect(saved).toMatchObject({
      llm_profile_ref: "externally-updated-llm",
      tools: [],
      mcp_server_refs: ["existing-mcp"],
      disabled_skills: ["existing-skill"],
      tool_concurrency_limit: 2,
    });
    expect(f.writes).toHaveLength(0);
    unmount();
    renderSettings();
    expect(
      await screen.findByRole("textbox", {
        name: I18nKey.MICHO$PERSONA_PROMPT,
      }),
    ).toHaveValue("Be playful and concise.");
  });

  it("keeps failed persona edits, rejects blank input, and restores defaults only on explicit save", async () => {
    const f = installPersonaFixture();
    renderSettings();
    const persona = await screen.findByRole("textbox", {
      name: I18nKey.MICHO$PERSONA_PROMPT,
    });
    fireEvent.change(persona, { target: { value: " " } });
    expect(
      screen.getByRole("button", { name: I18nKey.MICHO$SAVE_PERSONA }),
    ).toBeDisabled();
    fireEvent.change(persona, { target: { value: "A custom draft" } });
    f.setFailSave(true);
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.MICHO$SAVE_PERSONA }),
    );
    await screen.findByText(I18nKey.MICHO$PERSONA_SAVE_FAILED);
    expect(persona).toHaveValue("A custom draft");
    f.setFailSave(false);
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.MICHO$RESET_PERSONA }),
    );
    expect(persona).toHaveValue(MICHO_PERSONA);
    expect(f.saves).toHaveLength(1);
  });

  it("never substitutes defaults or overwrites a replaced profile", async () => {
    const f = installPersonaFixture();
    f.setFailRead(true);
    renderSettings();
    await screen.findByText(I18nKey.MICHO$PERSONA_LOAD_FAILED);
    expect(
      screen.queryByRole("textbox", { name: I18nKey.MICHO$PERSONA_PROMPT }),
    ).not.toBeInTheDocument();
    f.setFailRead(false);
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.MICHO$RETRY_PERSONA }),
    );
    const persona = await screen.findByRole("textbox", {
      name: I18nKey.MICHO$PERSONA_PROMPT,
    });
    fireEvent.change(persona, { target: { value: "Original profile draft" } });
    f.replaceProfile();
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.MICHO$SAVE_PERSONA }),
    );
    await screen.findByText(I18nKey.MICHO$PERSONA_SAVE_FAILED);
    expect(f.saves).toHaveLength(0);
    expect(persona).toHaveValue("Original profile draft");
  });

  it("does not expose local persona editing when Cloud is selected", async () => {
    const backends = getRegisteredBackends(),
      selection = getActiveSelection();
    installPersonaFixture();
    try {
      setRegisteredBackends([
        ...backends,
        {
          id: "synthetic-cloud",
          name: "Cloud",
          kind: "cloud",
          host: "https://synthetic.invalid",
          apiKey: "synthetic-key",
        },
      ]);
      setActiveSelection({ backendId: "synthetic-cloud", orgId: null });
      renderSettings(
        <ActiveBackendProvider>
          <MichoSettings />
        </ActiveBackendProvider>,
      );
      await screen.findByText(I18nKey.MICHO$PERSONA_LOCAL_ONLY);
      expect(
        screen.queryByRole("textbox", { name: I18nKey.MICHO$PERSONA_PROMPT }),
      ).not.toBeInTheDocument();
    } finally {
      setRegisteredBackends(backends);
      setActiveSelection(selection);
    }
  });

  it("renders an independent care card and persists not-now feedback instead of writing a chat message", async () => {
    const f = installMemoryFixture();
    f.enable();
    const ref = {
      sourceId: "source-a",
      sessionId: "session-a",
      segmentId: "live",
      messageId: "user",
      revision: "r1",
    };
    const card = {
      id: "care-one",
      userRef: ref,
      answerRef: null,
      kind: "care",
      status: "generated",
      response: "How did the repair go?",
      directDelivery: { status: "failed" },
      reason: "Follow up",
      createdAt: "2026-12-12T14:00:00Z",
      nextEligibleAt: null,
      closenessChange: 0,
      dimensionChanges: Object.fromEntries(
        MICHO_RELATIONSHIP_DIMENSIONS.map((key) => [key, 0]),
      ),
    };
    f.timeline.push(card);
    const feedback: unknown[] = [];
    server.use(
      http.post(
        `${endpoint}/companion/personality/feedback`,
        async ({ request }) => {
          feedback.push(await request.json());
          card.status = "suppressed";
          return HttpResponse.json(card);
        },
      ),
    );
    renderSettings(<MichoCareNotifications />);
    expect(
      await screen.findByRole("complementary", {
        name: I18nKey.MICHO$CARE_CARD,
      }),
    ).toHaveTextContent("How did the repair go?");
    expect(
      screen.getByRole("button", { name: I18nKey.MICHO$OPEN_CHAT }),
    ).toBeEnabled();
    await userEvent.click(
      screen.getByRole("button", {
        name: I18nKey.MEMORY$MICHO_FEEDBACK_NOT_NOW,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("complementary")).not.toBeInTheDocument(),
    );
    expect(feedback).toEqual([{ id: "care-one", feedback: "not_now" }]);
  });

  it("explains an unsupported card chat and can retry and reopen it after the backend supports it", async () => {
    const f = installPersonaFixture();
    f.enable();
    const card = {
      id: "click-care",
      userRef: {
        sourceId: "source-a",
        sessionId: "session-a",
        segmentId: "live",
        messageId: "user",
        revision: "r1",
      },
      answerRef: null,
      kind: "care",
      status: "generated",
      response: "慢慢来，我在。",
      reason: "Current topic",
      createdAt: new Date().toISOString(),
      nextEligibleAt: null,
      closenessChange: 0,
      dimensionChanges: Object.fromEntries(
        MICHO_RELATIONSHIP_DIMENSIONS.map((key) => [key, 0]),
      ),
      chat: { status: "unopened", conversationId: "new-card-chat" },
    };
    f.timeline.push(card);
    const identity = {
      profileId: "synthetic-micho",
      backendId: getActiveBackend().backend.id,
      updatedAt: new Date().toISOString(),
    };
    const requests: unknown[] = [];
    let supportsCardChat = false;
    const navigate = vi.fn();
    server.use(
      http.get(`${endpoint}/companion/identity`, () =>
        HttpResponse.json(identity),
      ),
      http.put(`${endpoint}/companion/identity`, () =>
        HttpResponse.json(identity),
      ),
      http.post(
        `${endpoint}/companion/personality/chat`,
        async ({ request }) => {
          requests.push(await request.json());
          if (!supportsCardChat) return HttpResponse.json({}, { status: 426 });
          card.chat.status = "ready";
          return HttpResponse.json({
            conversationId: "new-card-chat",
            profileId: identity.profileId,
            backendId: identity.backendId,
          });
        },
      ),
    );
    renderSettings(
      <NavigationProvider
        value={{
          currentPath: "/",
          conversationId: null,
          isNavigating: false,
          navigate,
        }}
      >
        <MichoCareNotifications />
      </NavigationProvider>,
    );
    const button = await screen.findByRole("button", {
      name: I18nKey.MICHO$OPEN_CHAT,
    });
    expect(requests).toHaveLength(0);

    await userEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      I18nKey.MICHO$CARD_CHAT_UNSUPPORTED,
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(button).toBeEnabled();

    supportsCardChat = true;
    await userEvent.click(button);
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/conversations/new-card-chat"),
    );
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    await waitFor(() => expect(requests).toHaveLength(3));

    expect(requests).toEqual([
      { id: card.id, identity },
      { id: card.id, identity },
      { id: card.id, identity },
    ]);
    expect(screen.getByRole("complementary")).toHaveTextContent(card.response);
  });

  it("recovers a proactive card after a transient settings rate limit without showing stale consent", async () => {
    const f = installMemoryFixture();
    f.enable();
    f.timeline.push({
      id: "recovering-care",
      userRef: {
        sourceId: "source-a",
        sessionId: "session-a",
        segmentId: "live",
        messageId: "user",
        revision: "r1",
      },
      answerRef: null,
      kind: "care",
      status: "generated",
      response: "记得整理文件夹。",
      reason: "文件归类",
      createdAt: new Date().toISOString(),
      nextEligibleAt: null,
      closenessChange: 0,
      dimensionChanges: Object.fromEntries(
        MICHO_RELATIONSHIP_DIMENSIONS.map((key) => [key, 0]),
      ),
      feedback: null,
    });
    let reads = 0;
    server.use(
      http.get(`${endpoint}/companion/settings`, () =>
        ++reads === 1
          ? HttpResponse.json({}, { status: 429 })
          : HttpResponse.json({
              analysisEnabled: true,
              proactiveContactEnabled: true,
              timeZone: "UTC",
            }),
      ),
    );

    renderSettings(<MichoCareNotifications />);

    await waitFor(() => expect(reads).toBe(1));
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(
      await screen.findByRole(
        "complementary",
        { name: I18nKey.MICHO$CARE_CARD },
        { timeout: 7500 },
      ),
    ).toHaveTextContent("记得整理文件夹。");
  }, 10000);

  it("shares Memory protocol verification across reads but rechecks after token rotation and logout", async () => {
    installMemoryFixture();
    let healthReads = 0;
    const tokens: string[] = [];
    server.use(
      http.get(`${endpoint}/healthz`, () => {
        healthReads++;
        return HttpResponse.json({ protocolVersion: 1 });
      }),
      http.get(`${endpoint}/companion/settings`, ({ request }) => {
        tokens.push(request.headers.get("authorization")!);
        return HttpResponse.json({
          analysisEnabled: false,
          proactiveContactEnabled: false,
          timeZone: "UTC",
        });
      }),
    );
    sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, "first-reader-token");

    await getMemoryServiceClient().getCompanionSettings();
    await getMemoryServiceClient().getCompanionSettings();
    expect(healthReads).toBe(1);
    sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, "rotated-reader-token");
    await getMemoryServiceClient().getCompanionSettings();
    clearMemoryAdminSession();
    expect(() => getMemoryServiceClient()).toThrow(/pair/i);
    sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, "rotated-reader-token");
    await getMemoryServiceClient().getCompanionSettings();

    expect(healthReads).toBe(3);
    expect(tokens).toEqual([
      "Bearer first-reader-token",
      "Bearer first-reader-token",
      "Bearer rotated-reader-token",
      "Bearer rotated-reader-token",
    ]);
  });
});
