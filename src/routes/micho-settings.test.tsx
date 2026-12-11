import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompanionSettings } from "@openhands/agent-memory";
import { server } from "#/mocks/node";
import {
  MEMORY_ADMIN_TOKEN_KEY,
  MEMORY_SERVICE_ENDPOINT,
} from "#/api/memory-service/memory-service.api";
import { I18nKey } from "#/i18n/declaration";
import MichoSettings from "./micho-settings";

vi.mock("#/api/agent-profiles-service/agent-profiles-service.api", () => ({
  default: { listProfiles: async () => ({ profiles: [] }) },
}));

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
  );
  return { writes };
}

describe("Micho settings page", () => {
  afterEach(() => sessionStorage.removeItem(MEMORY_ADMIN_TOKEN_KEY));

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
