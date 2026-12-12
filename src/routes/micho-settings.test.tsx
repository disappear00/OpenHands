import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import type {
  AgentProfile,
  AgentProfileSaveInput,
} from "@openhands/typescript-client";
import { MICHO_PERSONA } from "#/utils/micho-profile";
import type { CompanionSettings } from "@openhands/agent-memory";
import { server } from "#/mocks/node";
import {
  MEMORY_ADMIN_TOKEN_KEY,
  MEMORY_SERVICE_ENDPOINT,
} from "#/api/memory-service/memory-service.api";
import { I18nKey } from "#/i18n/declaration";
import MichoSettings from "./micho-settings";
import { ActiveBackendProvider } from "#/contexts/active-backend-context";
import {
  getActiveSelection,
  getRegisteredBackends,
  setActiveSelection,
  setRegisteredBackends,
} from "#/api/backend-registry/active-store";

function renderSettings() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MichoSettings />
    </QueryClientProvider>,
  );
}

function installMemoryFixture() {
  server.use(
    http.get("*/api/agent-profiles", () =>
      HttpResponse.json({ profiles: [], active_agent_profile_id: null }),
    ),
  );
  sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, "synthetic-admin-token");
  let settings: CompanionSettings = {
    analysisEnabled: false,
    proactiveContactEnabled: false,
    cooldownMs: 3_600_000,
    dailyLimit: 3,
    observationTtlMs: 86_400_000,
    quietHours: null,
    michoSourceIds: [],
    keywordRules: {
      distress: ["old distress"],
      positive: ["old positive"],
      highIntensity: [],
    },
  };
  const writes: CompanionSettings[] = [];
  const endpoint = `${new URL(MEMORY_SERVICE_ENDPOINT).origin}/api/agent-memory/v1`;
  server.use(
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
    http.get(`${endpoint}/companion/observations`, () => HttpResponse.json([])),
    http.get(`${endpoint}/companion/intents`, () => HttpResponse.json([])),
    http.get(`${endpoint}/companion/session`, () => HttpResponse.json(null)),
  );
  return { writes };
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
    system_message_suffix: "Existing suffix",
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
  let failRead = false;
  let failSave = false;
  let reads = 0;
  const saves: AgentProfileSaveInput[] = [];
  server.use(
    http.get("*/api/agent-profiles", () =>
      HttpResponse.json({
        profiles: [
          {
            id: profile.id,
            name: profile.name,
            agent_kind: profile.agent_kind,
            revision: profile.revision,
            llm_profile_ref: "existing-llm",
            mcp_server_refs: ["existing-mcp"],
          },
        ],
        active_agent_profile_id: "unrelated-active-profile",
      }),
    ),
    http.get("*/api/agent-profiles/micho", () => {
      reads += 1;
      return failRead
        ? HttpResponse.json({}, { status: 503 })
        : HttpResponse.json({ profile });
    }),
    http.post("*/api/agent-profiles/micho", async ({ request }) => {
      const input = (await request.json()) as AgentProfileSaveInput;
      saves.push(input);
      if (failSave) return HttpResponse.json({}, { status: 503 });
      profile = {
        ...input,
        id: profile.id,
        name: profile.name,
        revision: profile.revision + 1,
        schema_version: 1,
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
      profile = { ...profile, id: "replacement-micho" };
    },
    get reads() {
      return reads;
    },
  };
}

describe("Micho settings page", () => {
  afterEach(() => sessionStorage.removeItem(MEMORY_ADMIN_TOKEN_KEY));

  it("enabling Micho reuses platform memory and persists contextual analysis and inline consent separately", async () => {
    const f = installMemoryFixture();
    const platformWrites: unknown[] = [];
    server.use(
      http.patch("*/api/settings", async ({ request }) => {
        platformWrites.push(await request.json());
        return HttpResponse.json({ success: true });
      }),
    );
    renderSettings();
    await userEvent.click(
      await screen.findByRole("checkbox", { name: "MEMORY$MICHO_ANALYSIS" }),
    );
    await waitFor(() => expect(f.writes.at(-1)?.analysisEnabled).toBe(true));
    expect(platformWrites[0]).toMatchObject({
      agent_settings_diff: { agent_context: { load_memory: true } },
    });
    await userEvent.click(
      screen.getByRole("checkbox", { name: "MICHO$MODEL_ANALYSIS" }),
    );
    await waitFor(() =>
      expect(f.writes.at(-1)?.modelAnalysisEnabled).toBe(true),
    );
    expect(
      screen.getByRole("checkbox", { name: "MICHO$INLINE_COMPANION" }),
    ).toBeDisabled();
    await userEvent.click(
      screen.getByRole("checkbox", { name: "MEMORY$MICHO_PROACTIVE" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "MICHO$INLINE_COMPANION" }),
      ).toBeEnabled(),
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: "MICHO$INLINE_COMPANION" }),
    );
    await waitFor(() =>
      expect(f.writes.at(-1)?.inlineCompanionEnabled).toBe(true),
    );
  });

  it("edits the stored persona without changing permissions or other profile configuration", async () => {
    const f = installPersonaFixture();
    const { unmount } = renderSettings();
    const persona = await screen.findByRole("textbox", {
      name: "MICHO$PERSONA_PROMPT",
    });
    const suffix = screen.getByRole("textbox", {
      name: "MICHO$PERSONA_SUFFIX",
    });
    expect(persona).toHaveValue("Existing custom persona");
    fireEvent.change(persona, { target: { value: "Be playful and concise." } });
    fireEvent.change(suffix, { target: { value: "Prefer short replies." } });
    f.changeModel();
    await userEvent.click(
      screen.getByRole("button", { name: "MICHO$SAVE_PERSONA" }),
    );
    await screen.findByText("MICHO$PERSONA_SAVED");
    expect(f.saves).toHaveLength(1);
    expect(f.saves[0]).toMatchObject({
      persona: "Be playful and concise.",
      system_message_suffix: "Prefer short replies.",
      llm_profile_ref: "externally-updated-llm",
      tools: [],
      mcp_server_refs: ["existing-mcp"],
      disabled_skills: ["existing-skill"],
      tool_concurrency_limit: 2,
    });
    expect(f.saves[0]).not.toHaveProperty("id");
    expect(f.saves[0]).not.toHaveProperty("revision");
    expect(f.writes).toHaveLength(0);
    unmount();
    renderSettings();
    expect(
      await screen.findByRole("textbox", { name: "MICHO$PERSONA_PROMPT" }),
    ).toHaveValue("Be playful and concise.");
  });

  it("retains failed persona edits, rejects blank personas, and resets only after explicit save", async () => {
    const f = installPersonaFixture();
    renderSettings();
    const persona = await screen.findByRole("textbox", {
      name: "MICHO$PERSONA_PROMPT",
    });
    fireEvent.change(persona, { target: { value: " " } });
    expect(
      screen.getByRole("button", { name: "MICHO$SAVE_PERSONA" }),
    ).toBeDisabled();
    fireEvent.change(persona, { target: { value: "A custom draft" } });
    fireEvent.change(
      screen.getByRole("textbox", { name: I18nKey.MICHO$PERSONA_SUFFIX }),
      { target: { value: "" } },
    );
    f.setFailSave(true);
    await userEvent.click(
      screen.getByRole("button", { name: "MICHO$SAVE_PERSONA" }),
    );
    await screen.findByText("MICHO$PERSONA_SAVE_FAILED");
    expect(persona).toHaveValue("A custom draft");
    f.setFailSave(false);
    await userEvent.click(
      screen.getByRole("button", { name: "MICHO$SAVE_PERSONA" }),
    );
    await screen.findByText("MICHO$PERSONA_SAVED");
    expect(f.saves[1]).toMatchObject({ system_message_suffix: null });
    await userEvent.click(
      screen.getByRole("button", { name: "MICHO$RESET_PERSONA" }),
    );
    expect(persona).toHaveValue(MICHO_PERSONA);
    expect(f.saves).toHaveLength(2);
    await userEvent.click(
      screen.getByRole("button", { name: "MICHO$SAVE_PERSONA" }),
    );
    await screen.findByText("MICHO$PERSONA_SAVED");
    expect(f.saves[2]).toMatchObject({ persona: MICHO_PERSONA });
  });

  it("does not substitute defaults when the stored persona cannot be read", async () => {
    const f = installPersonaFixture();
    f.setFailRead(true);
    renderSettings();
    await screen.findByText("MICHO$PERSONA_LOAD_FAILED");
    expect(
      screen.queryByRole("textbox", { name: "MICHO$PERSONA_PROMPT" }),
    ).not.toBeInTheDocument();
    f.setFailRead(false);
    await userEvent.click(
      screen.getByRole("button", { name: "MICHO$RETRY_PERSONA" }),
    );
    expect(
      await screen.findByRole("textbox", { name: "MICHO$PERSONA_PROMPT" }),
    ).toHaveValue("Existing custom persona");
    expect(f.saves).toHaveLength(0);
  });

  it("does not overwrite a profile that was replaced while the form was open", async () => {
    const f = installPersonaFixture();
    renderSettings();
    const persona = await screen.findByRole("textbox", {
      name: I18nKey.MICHO$PERSONA_PROMPT,
    });
    fireEvent.change(persona, {
      target: { value: "A draft for the original profile" },
    });
    f.replaceProfile();
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.MICHO$SAVE_PERSONA }),
    );
    await screen.findByText(I18nKey.MICHO$PERSONA_SAVE_FAILED);
    expect(persona).toHaveValue("A draft for the original profile");
    expect(f.saves).toHaveLength(0);
  });

  it("does not offer persona writes to the fallback local server when Cloud is selected", async () => {
    const backends = getRegisteredBackends();
    const selection = getActiveSelection();
    const f = installPersonaFixture();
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
      render(
        <QueryClientProvider client={new QueryClient()}>
          <ActiveBackendProvider>
            <MichoSettings />
          </ActiveBackendProvider>
        </QueryClientProvider>,
      );
      await screen.findByText(I18nKey.MICHO$PERSONA_LOCAL_ONLY);
      expect(
        screen.queryByRole("textbox", { name: I18nKey.MICHO$PERSONA_PROMPT }),
      ).not.toBeInTheDocument();
      expect(f.reads).toBe(0);
      expect(f.saves).toHaveLength(0);
    } finally {
      setRegisteredBackends(backends);
      setActiveSelection(selection);
    }
  });

  it("keeps analysis and proactive contact opt-in on the dedicated settings page", async () => {
    const user = userEvent.setup();
    const { writes } = installMemoryFixture();

    renderSettings();
    expect(
      screen.getByRole("heading", { name: I18nKey.MEMORY$MICHO_TITLE }),
    ).toBeInTheDocument();
    const analysis = await screen.findByRole("checkbox", {
      name: I18nKey.MEMORY$MICHO_ANALYSIS,
    });
    const proactive = screen.getByRole("checkbox", {
      name: I18nKey.MEMORY$MICHO_PROACTIVE,
    });
    expect(analysis).not.toBeChecked();
    expect(proactive).not.toBeChecked();
    expect(proactive).toBeDisabled();

    await user.click(analysis);
    await waitFor(() => expect(proactive).toBeEnabled());
    await user.click(proactive);
    await waitFor(() => expect(proactive).toBeChecked());
    expect(
      writes.map(({ analysisEnabled, proactiveContactEnabled }) => [
        analysisEnabled,
        proactiveContactEnabled,
      ]),
    ).toEqual([
      [true, false],
      [true, true],
    ]);
  });

  it("saves keyword categories and contact limits without silently enabling either permission", async () => {
    const user = userEvent.setup();
    const { writes } = installMemoryFixture();
    const { unmount } = renderSettings();
    const distress = await screen.findByRole("textbox", {
      name: I18nKey.MICHO$DISTRESS_KEYWORDS,
    });
    await user.clear(distress);
    await user.type(distress, "Overloaded\nburnt out");
    await user.clear(
      screen.getByRole("textbox", { name: I18nKey.MICHO$POSITIVE_KEYWORDS }),
    );
    await user.type(
      screen.getByRole("textbox", { name: I18nKey.MICHO$HIGH_KEYWORDS }),
      "burnt out",
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: I18nKey.MICHO$COOLDOWN_MINUTES }),
      { target: { value: "15" } },
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: I18nKey.MICHO$DAILY_LIMIT }),
      { target: { value: "2" } },
    );
    fireEvent.change(
      screen.getByRole("spinbutton", {
        name: I18nKey.MICHO$OBSERVATION_TTL_HOURS,
      }),
      { target: { value: "12" } },
    );
    await user.click(
      screen.getByRole("checkbox", { name: I18nKey.MICHO$QUIET_HOURS }),
    );
    fireEvent.change(screen.getByLabelText(I18nKey.MICHO$QUIET_START), {
      target: { value: "22:00" },
    });
    fireEvent.change(screen.getByLabelText(I18nKey.MICHO$QUIET_END), {
      target: { value: "08:00" },
    });
    await user.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await screen.findByText(I18nKey.SETTINGS$SAVED);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      analysisEnabled: false,
      proactiveContactEnabled: false,
      cooldownMs: 900_000,
      dailyLimit: 2,
      observationTtlMs: 43_200_000,
      quietHours: { start: "22:00", end: "08:00" },
      keywordRules: {
        distress: ["Overloaded", "burnt out"],
        positive: [],
        highIntensity: ["burnt out"],
      },
    });
    unmount();
    renderSettings();
    expect(
      await screen.findByRole("textbox", {
        name: I18nKey.MICHO$DISTRESS_KEYWORDS,
      }),
    ).toHaveValue("Overloaded\nburnt out");
  });

  it("rejects invalid keyword edits before sending them", async () => {
    const { writes } = installMemoryFixture();
    renderSettings();
    const field = await screen.findByRole("textbox", {
      name: I18nKey.MICHO$DISTRESS_KEYWORDS,
    });
    fireEvent.change(field, { target: { value: "x".repeat(65) } });
    await userEvent.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      I18nKey.MICHO$RULES_INVALID,
    );
    expect(writes).toHaveLength(0);
  });

  it("keeps an unsaved keyword draft while permission changes save independently", async () => {
    const { writes } = installMemoryFixture();
    const user = userEvent.setup();
    renderSettings();
    const field = await screen.findByRole("textbox", {
      name: I18nKey.MICHO$DISTRESS_KEYWORDS,
    });
    await user.clear(field);
    await user.type(field, "overloaded");
    const analysis = screen.getByRole("checkbox", {
      name: I18nKey.MEMORY$MICHO_ANALYSIS,
    });
    await user.click(analysis);
    await waitFor(() => expect(analysis).toBeChecked());
    expect(field).toHaveValue("overloaded");
    await user.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await screen.findByText(I18nKey.SETTINGS$SAVED);
    expect(writes[1]).toMatchObject({
      analysisEnabled: true,
      proactiveContactEnabled: false,
      keywordRules: { distress: ["overloaded"] },
    });
  });

  it("retains failed edits so saving can be retried", async () => {
    installMemoryFixture();
    let fail = true;
    const endpoint = `${new URL(MEMORY_SERVICE_ENDPOINT).origin}/api/agent-memory/v1`;
    server.use(
      http.put(`${endpoint}/companion/settings`, async ({ request }) =>
        fail
          ? HttpResponse.json({}, { status: 503 })
          : HttpResponse.json(await request.json()),
      ),
    );
    renderSettings();
    const field = await screen.findByRole("textbox", {
      name: I18nKey.MICHO$DISTRESS_KEYWORDS,
    });
    fireEvent.change(field, { target: { value: "overloaded" } });
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      I18nKey.ERROR$GENERIC,
    );
    expect(field).toHaveValue("overloaded");
    fail = false;
    await user.click(
      screen.getByRole("button", { name: I18nKey.SETTINGS$SAVE_CHANGES }),
    );
    await screen.findByText(I18nKey.SETTINGS$SAVED);
    expect(field).toHaveValue("overloaded");
  });

  it("explains unavailable memory without hiding profile setup", () => {
    renderSettings();
    expect(screen.getByRole("status")).toHaveTextContent(
      I18nKey.MEMORY$UNAVAILABLE,
    );
    expect(
      screen.getByRole("button", { name: I18nKey.MEMORY$MICHO_PROFILE_SETUP }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});
