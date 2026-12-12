import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BackendConnectionOptions,
  BackendForm,
} from "#/components/features/backends/backend-form-modal";
import { ActiveBackendProvider } from "#/contexts/active-backend-context";
import {
  setActiveSelection,
  setRegisteredBackends,
  getRegisteredBackends,
} from "#/api/backend-registry/active-store";
import type { Backend } from "#/api/backend-registry/types";

const validateLocalBackend = vi.hoisted(() => vi.fn());

vi.mock("#/api/agent-server-compatibility", () => ({
  getDisplayAgentServerVersion: vi.fn(),
  clearCachedAgentServerInfo: vi.fn(),
  validateLocalBackend,
}));
vi.mock("#/hooks/query/use-backends-health", () => ({
  useBackendsHealth: () => ({}),
  isInvalidBackendApiKeyHealthError: () => false,
  isMissingBackendApiKeyHealthError: () => false,
  isCloudBackendLoggedOutHealthError: () => false,
}));

afterEach(() => {
  vi.clearAllMocks();
  setRegisteredBackends([]);
  setActiveSelection(null);
});

function renderForm(onConnected = vi.fn()) {
  render(<BackendConnectionOptions onConnected={onConnected} />);
  return onConnected;
}

describe("local backend connection form", () => {
  it("offers only the local protocol and normalizes a successful connection", async () => {
    validateLocalBackend.mockResolvedValue("1.66.0");
    const onConnected = renderForm();

    expect(screen.queryByTestId("add-backend-kind")).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId("add-backend-name"), {
      target: { value: "My Agent Server" },
    });
    fireEvent.change(screen.getByTestId("add-backend-host"), {
      target: { value: "localhost:18000/" },
    });
    fireEvent.click(screen.getByTestId("add-backend-submit"));

    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
    expect(onConnected).toHaveBeenCalledWith(
      {
        name: "My Agent Server",
        host: "http://localhost:18000",
        apiKey: "",
        kind: "local",
      },
      "manual",
      { agentServerVersion: "1.66.0" },
    );
  });

  it("keeps the form open and shows an error when connection validation fails", async () => {
    validateLocalBackend.mockRejectedValue(new Error("connection refused"));
    const onConnected = renderForm();

    fireEvent.change(screen.getByTestId("add-backend-name"), {
      target: { value: "Unavailable server" },
    });
    fireEvent.change(screen.getByTestId("add-backend-host"), {
      target: { value: "localhost:18000" },
    });
    fireEvent.click(screen.getByTestId("add-backend-submit"));

    await screen.findByRole("alert");
    expect(onConnected).not.toHaveBeenCalled();
    expect(screen.getByTestId("add-backend-form")).toBeInTheDocument();
  });

  it("persists an edited API key without changing the backend identity", async () => {
    validateLocalBackend.mockResolvedValue("1.66.0");
    const backend: Backend = {
      id: "edit-local",
      name: "Existing server",
      host: "http://localhost:18000",
      apiKey: "old-key",
      kind: "local",
    };
    setRegisteredBackends([backend]);
    setActiveSelection({ backendId: backend.id });
    const onSubmitted = vi.fn();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ActiveBackendProvider>
          <BackendForm
            mode="edit"
            backend={backend}
            onSubmitted={onSubmitted}
            testIdRoot="edit-backend"
          />
        </ActiveBackendProvider>
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByTestId("edit-backend-api-key"), {
      target: { value: "new-key" },
    });
    fireEvent.click(screen.getByTestId("edit-backend-submit"));

    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
    expect(getRegisteredBackends()).toEqual([
      expect.objectContaining({ id: backend.id, apiKey: "new-key" }),
    ]);
  });
});
