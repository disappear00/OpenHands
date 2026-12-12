import { render, screen, waitFor, cleanup, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CareIntent } from "@openhands/agent-memory";
import { server } from "#/mocks/node";
import {
  MEMORY_ADMIN_TOKEN_KEY,
  MEMORY_SERVICE_ENDPOINT,
} from "#/api/memory-service/memory-service.api";
import { useMichoUnread } from "#/hooks/use-micho-unread";
import { OpenHandsLogoButton } from "#/components/shared/buttons/openhands-logo-button";
import { NavigationProvider } from "#/context/navigation-context";
import { useMichoReadStore } from "#/stores/micho-read-store";

const OTHER_CONVERSATION = "Other conversation";

function MichoLogo() {
  const { hasUnread } = useMichoUnread("micho-session");
  return (
    <OpenHandsLogoButton
      to="/conversations/micho-session"
      ariaLabel="Micho"
      notificationDot={hasUnread}
    />
  );
}

function Banner() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <NavigationProvider
      value={{
        currentPath: location.pathname,
        navigate,
        conversationId: null,
        isNavigating: false,
      }}
    >
      <MichoLogo />
      <button onClick={() => navigate("/conversations/other")}>
        {OTHER_CONVERSATION}
      </button>
    </NavigationProvider>
  );
}

function fixture() {
  sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, "synthetic-admin-token");
  let intents: CareIntent[] = [];
  const endpoint = `${new URL(MEMORY_SERVICE_ENDPOINT).origin}/api/agent-memory/v1`;
  let reads = 0;
  server.use(
    http.get(`${endpoint}/healthz`, () =>
      HttpResponse.json({ version: "0.1.0", protocolVersion: 1 }),
    ),
    http.get(`${endpoint}/companion/intents`, () => {
      reads += 1;
      return HttpResponse.json(intents);
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const mount = () =>
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/conversations/other"]}>
          <Banner />
          <Banner />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  const addCare = async (id: string, conversationId = "micho-session") => {
    intents = [
      ...intents,
      {
        id,
        conversationId,
        status: "dispatched",
        createdAt: "2026-12-12T01:00:00Z",
        observationId: `observation-${id}`,
        reason: "distress",
        notBefore: 0,
        ref: {
          sourceId: "synthetic",
          sessionId: "other",
          segmentId: "segment",
          messageId: id,
          revision: "1",
        },
      },
    ];
    await act(async () => {
      await client.invalidateQueries();
    });
  };
  return {
    mount,
    addCare,
    client,
    get reads() {
      return reads;
    },
  };
}

beforeEach(() => {
  localStorage.clear();
  useMichoReadStore.setState({ readIntentIds: {} });
});
afterEach(() => {
  cleanup();
  sessionStorage.removeItem(MEMORY_ADMIN_TOKEN_KEY);
  vi.restoreAllMocks();
});

it("shows the first proactive care on both banners and clears it only after opening Micho", async () => {
  // The old implementation could automatically record an unseen first care.
  localStorage.setItem("openhands-micho-care-read-at", "2026-12-12T01:00:00Z");
  const user = userEvent.setup();
  const f = fixture();
  f.mount();
  await waitFor(() => expect(f.reads).toBeGreaterThan(0));
  await f.addCare("first");
  await waitFor(() =>
    expect(
      screen.getAllByTestId("micho-sidebar-notification-dot"),
    ).toHaveLength(2),
  );
  await user.click(screen.getAllByRole("link", { name: "Micho" })[0]);
  await waitFor(() =>
    expect(
      screen.queryByTestId("micho-sidebar-notification-dot"),
    ).not.toBeInTheDocument(),
  );
  await user.click(
    screen.getAllByRole("button", { name: "Other conversation" })[0],
  );
  await f.addCare("late-dispatch-with-same-created-time");
  await waitFor(() =>
    expect(
      screen.getAllByTestId("micho-sidebar-notification-dot"),
    ).toHaveLength(2),
  );
  cleanup();
  f.mount();
  expect(screen.getAllByTestId("micho-sidebar-notification-dot")).toHaveLength(
    2,
  );
  await user.click(screen.getAllByRole("link", { name: "Micho" })[0]);
  cleanup();
  const storageKey = useMichoReadStore.persist.getOptions().name;
  if (!storageKey) throw new Error("Missing read-state storage");
  const stored = localStorage.getItem(storageKey);
  useMichoReadStore.setState({ readIntentIds: {} });
  localStorage.setItem(storageKey, stored!);
  await useMichoReadStore.persist.rehydrate();
  f.mount();
  expect(
    screen.queryByTestId("micho-sidebar-notification-dot"),
  ).not.toBeInTheDocument();
  f.client.clear();
});

it("does not acknowledge care in a hidden window or confuse another binding with this session", async () => {
  const user = userEvent.setup();
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  const f = fixture();
  f.mount();
  await waitFor(() => expect(f.reads).toBeGreaterThan(0));
  await f.addCare("other-binding", "different-micho-session");
  expect(
    screen.queryByTestId("micho-sidebar-notification-dot"),
  ).not.toBeInTheDocument();
  await f.addCare("new-care");
  await user.click(screen.getAllByRole("link", { name: "Micho" })[0]);
  expect(screen.getAllByTestId("micho-sidebar-notification-dot")).toHaveLength(
    2,
  );
  visibility.mockReturnValue("visible");
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await waitFor(() =>
    expect(
      screen.queryByTestId("micho-sidebar-notification-dot"),
    ).not.toBeInTheDocument(),
  );
  f.client.clear();
});
