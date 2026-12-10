import {
  ConversationClient,
  FileClient,
  ProfilesClient,
  SettingsClient,
  VSCodeClient,
} from "@openhands/typescript-client/clients";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { server } from "#/mocks/node";
import { WORKSPACE_TAG_KEY } from "#/api/agent-server-adapter";
import {
  __resetActiveStoreForTests,
  setActiveSelection,
  setRegisteredBackends,
} from "#/api/backend-registry/active-store";
import {
  getStoredConversationMetadata,
  setStoredConversationMetadata,
} from "#/api/conversation-metadata-store";
import type { Backend } from "#/api/backend-registry/types";
import { clearCachedAgentServerInfo } from "#/api/agent-server-compatibility";
import AgentServerConversationService from "#/api/conversation-service/agent-server-conversation-service.api";
import { AUTOMATION_SETUP_SYSTEM_SUFFIX } from "#/api/automation-form-client-tool";
import HooksService from "#/api/hooks-service";

const {
  mockHttpGet,
  mockHttpPost,
  mockHttpDelete,
  mockConversationClient,
  mockFileClient,
  mockSettingsClient,
  mockSwitchProfile,
  mockSwitchLLM,
  mockGetModelRouter,
  mockAddModelRouterRoute,
  mockSwitchModelRouter,
  mockSendEvent,
  mockGetConversation,
  mockSearchConversations,
  mockUpdateConversation,
  mockForkConversation,
  mockGetEvent,
  mockSwitchAcpModel,
  mockVSCodeGetUrl,
  mockVSCodeGetStatus,
  mockGetSettings,
  mockGetSettingsForConversation,
  mockGetProfile,
  mockActivateProfile,
  mockListProfiles,
  mockSaveProfile,
} = vi.hoisted(() => ({
  mockHttpGet: vi.fn(),
  mockHttpPost: vi.fn(),
  mockHttpDelete: vi.fn(),
  mockConversationClient: vi.fn(),
  mockFileClient: vi.fn(),
  mockSettingsClient: vi.fn(),
  mockSwitchProfile: vi.fn(),
  mockSwitchLLM: vi.fn(),
  mockGetModelRouter: vi.fn(),
  mockAddModelRouterRoute: vi.fn(),
  mockSwitchModelRouter: vi.fn(),
  mockSendEvent: vi.fn(),
  mockGetConversation: vi.fn(),
  mockSearchConversations: vi.fn(),
  mockUpdateConversation: vi.fn(),
  mockForkConversation: vi.fn(),
  mockGetEvent: vi.fn(),
  mockSwitchAcpModel: vi.fn(),
  mockVSCodeGetUrl: vi.fn(),
  mockVSCodeGetStatus: vi.fn(),
  mockGetSettings: vi.fn(),
  mockGetSettingsForConversation: vi.fn(),
  mockGetProfile: vi.fn(),
  mockActivateProfile: vi.fn(),
  mockListProfiles: vi.fn(),
  mockSaveProfile: vi.fn(),
}));

vi.mock("@openhands/typescript-client/clients", async () => {
  const actual = await vi.importActual<
    typeof import("@openhands/typescript-client/clients")
  >("@openhands/typescript-client/clients");
  return {
    ...actual,
    ConversationClient: vi.fn(function ConversationClientMock() {
      return mockConversationClient();
    }),
    FileClient: vi.fn(function FileClientMock() {
      return mockFileClient();
    }),
    ProfilesClient: vi.fn(function ProfilesClientMock() {
      return {
        getProfile: mockGetProfile,
        activateProfile: mockActivateProfile,
        listProfiles: mockListProfiles,
        saveProfile: mockSaveProfile,
      };
    }),
    SettingsClient: vi.fn(function SettingsClientMock() {
      return mockSettingsClient();
    }),
    VSCodeClient: vi.fn(function VSCodeClientMock() {
      return { getUrl: mockVSCodeGetUrl, getStatus: mockVSCodeGetStatus };
    }),
  };
});

vi.mock("#/api/agent-server-config", () => ({
  DEFAULT_WORKING_DIR: "workspace/project",
  getAgentServerBaseUrl: vi.fn(() => "http://localhost:54928"),
  getAgentServerSessionApiKey: vi.fn(() => "test-api-key"),
  getAgentServerWorkingDir: vi.fn(() => "/workspace/project/agent-canvas"),
  buildConversationWorkingDir: vi.fn(
    (id: string) => `/state/workspaces/${id.replace(/-/g, "")}`,
  ),
  buildConversationWorkingDirForBackend: vi.fn(
    (id: string) => `/state/workspaces/${id.replace(/-/g, "")}`,
  ),
  getWorkspaceRootForBackend: vi.fn(() => "/workspace/project/agent-canvas"),
  getAgentServerHeaders: vi.fn(() => ({ "X-Session-API-Key": "test-api-key" })),
  shouldLoadPublicSkills: vi.fn(() => true),
  syncBakedSessionApiKey: vi.fn(),
  getLockedCloudHost: vi.fn(() => null),
  getLockedCloudAuthMode: vi.fn(() => "api-key"),
}));

vi.mock("#/api/settings-service/settings-service.api", () => ({
  default: {
    getSettings: mockGetSettings,
    getSettingsForConversation: mockGetSettingsForConversation,
  },
}));

const localBackend: Backend = {
  id: "self-hosted",
  name: "Self-hosted",
  host: "http://localhost:54928",
  apiKey: "test-api-key",
  kind: "local",
};

const makeDirectConversation = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: "conv-1",
  title: "Conversation title",
  created_at: "2026-07-01T12:00:00.000Z",
  updated_at: "2026-07-01T12:01:00.000Z",
  execution_status: "idle",
  metrics: null,
  workspace: { working_dir: "/workspace/project/agent-canvas" },
  ...overrides,
});

const message = {
  role: "user" as const,
  content: [{ type: "text" as const, text: "Please inspect the project" }],
};

interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Register MSW handlers for the given HTTP methods on any URL and record every
 * intercepted request. Each handler responds with `response` (JSON by default,
 * or the raw value when it is a `Blob`/`HttpResponse`). Returns the mutable
 * array of recorded requests so tests can assert on the real wire calls.
 */
function captureRequests(
  methods: Array<"get" | "post" | "patch" | "delete" | "put">,
  response: unknown = {},
): RecordedRequest[] {
  const recorded: RecordedRequest[] = [];
  const handlers = methods.map((method) =>
    http[method]("*", async ({ request }) => {
      recorded.push({
        method: request.method,
        url: request.url,
        headers: Object.fromEntries(request.headers.entries()),
        body: await readJsonBody(request),
      });
      if (response instanceof HttpResponse) return response;
      if (response instanceof Blob) return new HttpResponse(response);
      return HttpResponse.json(response as never);
    }),
  );
  server.use(...handlers);
  return recorded;
}

describe("AgentServerConversationService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHttpGet.mockReset();
    mockHttpPost.mockReset();
    mockHttpDelete.mockReset();
    mockGetProfile.mockReset();
    mockActivateProfile.mockReset();
    mockListProfiles.mockReset();
    mockSaveProfile.mockReset();
    mockSwitchProfile.mockReset();
    mockSwitchLLM.mockReset();
    mockGetModelRouter.mockReset();
    mockAddModelRouterRoute.mockReset();
    mockSwitchModelRouter.mockReset();
    mockSendEvent.mockReset();
    mockGetConversation.mockReset();
    mockSearchConversations.mockReset();
    mockUpdateConversation.mockReset();
    mockForkConversation.mockReset();
    mockGetEvent.mockReset();
    mockSwitchAcpModel.mockReset();
    mockVSCodeGetUrl.mockReset();
    mockVSCodeGetStatus.mockReset();
    vi.mocked(ConversationClient).mockClear();
    vi.mocked(FileClient).mockClear();
    vi.mocked(ProfilesClient).mockClear();
    vi.mocked(SettingsClient).mockClear();
    vi.mocked(VSCodeClient).mockClear();

    mockConversationClient.mockReturnValue({
      createConversation: async (payload: unknown) => {
        const response = await mockHttpPost("/api/conversations", payload);
        return response.data;
      },
      getConversations: async (conversationIds: string[]) => {
        const response = await mockHttpGet("/api/conversations", {
          params: { ids: conversationIds },
        });
        return response.data;
      },
      deleteConversation: async (conversationId: string) => {
        const response = await mockHttpDelete(
          `/api/conversations/${conversationId}`,
        );
        return response.data;
      },
      searchConversations: mockSearchConversations,
      getConversation: mockGetConversation,
      sendEvent: mockSendEvent,
      updateConversation: mockUpdateConversation,
      forkConversation: mockForkConversation,
      getEvent: mockGetEvent,
      switchAcpModel: mockSwitchAcpModel,
      switchProfile: mockSwitchProfile,
      switchLLM: mockSwitchLLM,
      getModelRouter: mockGetModelRouter,
      addModelRouterRoute: mockAddModelRouterRoute,
      switchModelRouter: mockSwitchModelRouter,
    });
    mockFileClient.mockReturnValue({
      downloadTextFile: async (path: string) => {
        const response = await mockHttpGet("/api/file/download", {
          params: { path },
          responseType: "arrayBuffer",
        });
        return new TextDecoder().decode(response.data);
      },
      downloadTrajectory: async (conversationId: string) => {
        const response = await mockHttpGet(
          `/api/file/download-trajectory/${conversationId}`,
          { responseType: "blob" },
        );
        return response.data;
      },
      // @spec WUP-001 鈥?createConversation resolves relative working dirs
      // via FileClient.getHome before sending the conversation-start payload.
      getHome: async () => ({ home: "/Users/agent" }),
    });
    mockSettingsClient.mockReturnValue({
      listSecrets: vi.fn().mockResolvedValue({ secrets: [] }),
    });
  });

  describe("remaining public conversation contracts", () => {
    beforeEach(() => {
      window.localStorage.clear();
      setRegisteredBackends([localBackend]);
      setActiveSelection({ backendId: localBackend.id });
    });

    it("replaces the complete tag map and returns refreshed tags", async () => {
      const tags = { owner: "alice", acpserver: "codex" };
      mockUpdateConversation.mockResolvedValue(undefined);
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ tags })],
      });
      const result =
        await AgentServerConversationService.updateConversationTags(
          "conv-1",
          tags,
        );
      expect(mockUpdateConversation).toHaveBeenCalledWith("conv-1", { tags });
      expect(result.tags).toEqual(tags);
    });

    it("rejects tag updates when the refreshed conversation is missing", async () => {
      mockUpdateConversation.mockResolvedValue(undefined);
      mockHttpGet.mockResolvedValue({ data: [] });
      await expect(
        AgentServerConversationService.updateConversationTags("gone", {}),
      ).rejects.toThrow("gone");
    });

    it("applies tag flags locally as a full replacement map merged with current tags", async () => {
      const refreshedTags = {
        origin: "slack",
        acpserver: "codex",
        archived: "true",
      };
      mockUpdateConversation.mockResolvedValue(undefined);
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ tags: refreshedTags })],
      });
      const result =
        await AgentServerConversationService.updateConversationTagFlags(
          "conv-1",
          { origin: "slack", acpserver: "codex", pinned: "true" },
          { archived: true, pinned: false },
        );
      // Local PATCH is replace-all: the writer merges the flag changes into
      // the current map, preserving unrelated and reserved keys.
      expect(mockUpdateConversation).toHaveBeenCalledWith("conv-1", {
        tags: refreshedTags,
      });
      expect(result.tags).toEqual(refreshedTags);
    });

    it("replaces a local tag map with the complete new map", async () => {
      const nextTags = { owner: "alice", automationdraftid: "draft-1" };
      mockUpdateConversation.mockResolvedValue(undefined);
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ tags: nextTags })],
      });

      const result =
        await AgentServerConversationService.replaceConversationTags(
          "conv-1",
          { owner: "alice", automationeditid: "auto-1" },
          nextTags,
        );

      expect(mockUpdateConversation).toHaveBeenCalledWith("conv-1", {
        tags: nextTags,
      });
      expect(result.tags).toEqual(nextTags);
    });

    it("preserves disabled editor capability and explicit runtime credentials", async () => {
      const status = { enabled: false, running: false };
      mockVSCodeGetStatus.mockResolvedValue(status);
      await expect(
        AgentServerConversationService.getVSCodeStatus(
          "https://runtime.example.test/api/conversations/conv-1",
          "session-key",
        ),
      ).resolves.toEqual(status);
      expect(VSCodeClient).toHaveBeenCalledWith(
        expect.objectContaining({
          host: "https://runtime.example.test",
          apiKey: "session-key",
        }),
      );
    });

    it.each([
      { agent_profile_id: 42, revision: 1 },
      { agent_profile_id: "profile", revision: "one" },
    ])(
      "rejects malformed launched profile metadata: %j",
      async (launched_agent_profile) => {
        mockHttpGet.mockResolvedValue({
          data: [makeDirectConversation({ launched_agent_profile })],
        });
        const [result] =
          await AgentServerConversationService.batchGetAppConversations([
            "conv-1",
          ]);
        expect(result?.launched_agent_profile).toBeNull();
      },
    );

    it("filters malformed entries out of server-provided child IDs", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          makeDirectConversation({
            sub_conversation_ids: ["planner", 17, null, {}],
          }),
        ],
      });
      const [result] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-1",
        ]);
      expect(result?.sub_conversation_ids).toEqual(["planner"]);
    });

    it.each([false, true])(
      "returns no planner without server children or a stored hint, parent exists=%s",
      async (parentExists) => {
        if (parentExists)
          setStoredConversationMetadata("parent", {
            selected_repository: null,
            selected_branch: null,
            git_provider: null,
          });
        mockHttpGet.mockResolvedValue({
          data: parentExists
            ? [
                makeDirectConversation({
                  id: "parent",
                  sub_conversation_ids: [],
                }),
              ]
            : [],
        });
        await expect(
          AgentServerConversationService.getLocalPlanningConversationIds(
            "parent",
          ),
        ).resolves.toEqual([]);
        expect(mockHttpGet).toHaveBeenCalledExactlyOnceWith(
          "/api/conversations",
          { params: { ids: ["parent"] } },
        );
      },
    );

    it.each([false, true])(
      "uses stored planner metadata when server children are unavailable, fails=%s",
      async (fails) => {
        setStoredConversationMetadata("parent", {
          selected_repository: null,
          selected_branch: null,
          git_provider: null,
          local_planning_conversation_id: "stored-planner",
        });
        if (fails) mockHttpGet.mockRejectedValue(new Error("old server"));
        else
          mockHttpGet.mockResolvedValue({
            data: [
              makeDirectConversation({
                id: "parent",
                sub_conversation_ids: [],
              }),
            ],
          });
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
          await expect(
            AgentServerConversationService.getLocalPlanningConversationIds(
              "parent",
            ),
          ).resolves.toEqual(["stored-planner"]);
        } finally {
          warn.mockRestore();
        }
      },
    );
  });

  describe("readConversationFile", () => {
    it("downloads the plan from the conversation's own working_dir when no filePath is provided", async () => {
      const encodedPlan = new TextEncoder().encode("# PLAN content").buffer;
      mockHttpGet.mockImplementation((url: string) => {
        if (url === "/api/conversations") {
          return Promise.resolve({
            data: [
              {
                id: "conv-123",
                created_at: "2024-01-01",
                updated_at: "2024-01-01",
                workspace: {
                  working_dir: "/workspace/project/agent-canvas/conv-123",
                },
              },
            ],
          });
        }
        return Promise.resolve({ data: encodedPlan });
      });

      const content =
        await AgentServerConversationService.readConversationFile("conv-123");

      expect(content).toBe("# PLAN content");
      expect(ConversationClient).toHaveBeenCalledWith({
        host: "http://localhost:54928",
        apiKey: "test-api-key",
        workingDir: "/workspace/project/agent-canvas",
      });
      expect(FileClient).toHaveBeenCalledWith({
        conversationId: "conv-123",
        host: "http://localhost:54928",
        apiKey: "test-api-key",
        workingDir: "/workspace/project/agent-canvas/conv-123",
      });
      expect(mockHttpGet).toHaveBeenCalledWith(
        "/api/file/download",
        expect.objectContaining({
          params: {
            path: "/workspace/project/agent-canvas/conv-123/.agents_tmp/PLAN.md",
          },
          responseType: "arrayBuffer",
        }),
      );
    });

    it("rejects explicit file paths outside the conversation workspace", async () => {
      mockHttpGet.mockImplementation((url: string) => {
        if (url === "/api/conversations") {
          return Promise.resolve({
            data: [
              {
                id: "conv-123",
                created_at: "2024-01-01",
                updated_at: "2024-01-01",
                workspace: {
                  working_dir: "/workspace/project/agent-canvas/conv-123",
                },
              },
            ],
          });
        }
        return Promise.resolve({ data: new ArrayBuffer(0) });
      });

      await expect(
        AgentServerConversationService.readConversationFile(
          "conv-123",
          "/workspace/project/agent-canvas/other/PLAN.md",
        ),
      ).rejects.toThrow(
        "Conversation file path must stay inside the workspace",
      );
      expect(mockHttpGet).not.toHaveBeenCalledWith(
        "/api/file/download",
        expect.anything(),
      );
    });
  });
  it("downloads the plan when the conversation workspace uses a Windows path", async () => {
    const encodedPlan = new TextEncoder().encode("# Windows PLAN").buffer;

    mockHttpGet.mockImplementation((url: string) => {
      if (url === "/api/conversations") {
        return Promise.resolve({
          data: [
            {
              id: "conv-windows",
              created_at: "2024-01-01",
              updated_at: "2024-01-01",
              workspace: {
                working_dir: "C:\\Users\\DELL\\workspaces\\conv-windows",
              },
            },
          ],
        });
      }

      return Promise.resolve({ data: encodedPlan });
    });

    const content =
      await AgentServerConversationService.readConversationFile("conv-windows");

    expect(content).toBe("# Windows PLAN");
    expect(mockHttpGet).toHaveBeenCalledWith(
      "/api/file/download",
      expect.objectContaining({
        params: {
          path: "C:/Users/DELL/workspaces/conv-windows/.agents_tmp/PLAN.md",
        },
        responseType: "arrayBuffer",
      }),
    );
  });
  describe("createConversation", () => {
    // #16885 鈥?A named agent profile's pinned LLM (llm_profile_ref) must reach
    // the agent-server as `title_llm_profile` when no explicit preference is
    // set, so the title uses the same model as the running agent. These cover
    // the conversation-creation integration criterion at the service boundary
    // (the POST /api/conversations payload), not just the resolver.
    it("sends the agent profile's pinned LLM as title_llm_profile when no explicit preference is set", async () => {
      mockGetSettings.mockResolvedValue({
        title_llm_profile: null,
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockListProfiles.mockResolvedValue({
        profiles: [
          {
            name: "fast",
            model: "anthropic/claude-haiku",
            base_url: null,
            api_key_set: true,
          },
          {
            name: "powerful",
            model: "anthropic/claude-sonnet",
            base_url: null,
            api_key_set: true,
          },
        ],
        active_profile: "fast",
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        agentLlmProfileRef: "powerful",
      });

      expect(mockHttpPost).toHaveBeenCalledWith(
        "/api/conversations",
        expect.objectContaining({ title_llm_profile: "powerful" }),
      );
    });

    it("keeps an explicit title_llm_profile preference over the agent profile's pinned LLM", async () => {
      mockGetSettings.mockResolvedValue({
        title_llm_profile: "Titles",
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockListProfiles.mockResolvedValue({
        profiles: [
          {
            name: "Titles",
            model: "anthropic/claude-haiku-3-5",
            base_url: null,
            api_key_set: true,
          },
          {
            name: "powerful",
            model: "anthropic/claude-sonnet",
            base_url: null,
            api_key_set: true,
          },
        ],
        active_profile: "powerful",
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        agentLlmProfileRef: "powerful",
      });

      expect(mockHttpPost).toHaveBeenCalledWith(
        "/api/conversations",
        expect.objectContaining({ title_llm_profile: "Titles" }),
      );
    });

    it("falls back to the active profile when the agent profile's pinned LLM is no longer available", async () => {
      mockGetSettings.mockResolvedValue({
        title_llm_profile: null,
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockListProfiles.mockResolvedValue({
        profiles: [
          {
            name: "fast",
            model: "anthropic/claude-haiku",
            base_url: null,
            api_key_set: true,
          },
        ],
        active_profile: "fast",
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      // "powerful" was deleted since the profile was saved, so the resolver
      // must degrade to the account-wide active profile instead of sending an
      // unresolvable name.
      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        agentLlmProfileRef: "powerful",
      });

      expect(mockHttpPost).toHaveBeenCalledWith(
        "/api/conversations",
        expect.objectContaining({ title_llm_profile: "fast" }),
      );
    });

    it("generates a unique conversation_id and isolated working_dir per call", async () => {
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
      });
      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
      });

      // The first conversation on a cold agent-server can exceed the client's
      // default timeout, so createConversation constructs its ConversationClient
      // with the extended CREATE_CONVERSATION_TIMEOUT_MS (5 minutes).
      expect(ConversationClient).toHaveBeenCalledWith({
        host: "http://localhost:54928",
        apiKey: "test-api-key",
        workingDir: "/workspace/project/agent-canvas",
        timeout: 300000,
      });
      expect(mockHttpPost).toHaveBeenCalledTimes(2);
      const [firstCall, secondCall] = mockHttpPost.mock.calls;
      const firstPayload = firstCall[1] as {
        conversation_id: string;
        workspace: { working_dir: string };
        worktree: boolean;
      };
      const secondPayload = secondCall[1] as {
        conversation_id: string;
        workspace: { working_dir: string };
        worktree: boolean;
      };

      expect(firstPayload.conversation_id).toBeTruthy();
      expect(secondPayload.conversation_id).toBeTruthy();
      expect(firstPayload.conversation_id).not.toBe(
        secondPayload.conversation_id,
      );
      const firstHex = firstPayload.conversation_id.replace(/-/g, "");
      const secondHex = secondPayload.conversation_id.replace(/-/g, "");
      expect(firstPayload.workspace.working_dir).toBe(
        `/state/workspaces/${firstHex}`,
      );
      expect(secondPayload.workspace.working_dir).toBe(
        `/state/workspaces/${secondHex}`,
      );
      expect(firstPayload.worktree).toBe(true);
      expect(secondPayload.worktree).toBe(true);
    });

    // @spec WUP-001 鈥?When the default working_dir is relative, the
    // conversation-start payload must be anchored against the agent-server
    // home dir so the worktree and later file uploads agree on a writable
    // absolute path.
    it("resolves relative default working dirs against /api/file/home", async () => {
      const { buildConversationWorkingDirForBackend: mockedBuilder } =
        await import("#/api/agent-server-config");
      vi.mocked(mockedBuilder).mockImplementationOnce(
        (id: string) => `workspace/project/${id.replace(/-/g, "")}`,
      );
      const { clearAgentServerHomeDirCache } =
        await import("#/api/agent-server-home");
      clearAgentServerHomeDirCache();

      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
      });

      const [payloadCall] = mockHttpPost.mock.calls;
      const payload = payloadCall[1] as {
        conversation_id: string;
        workspace: { working_dir: string };
      };
      const hex = payload.conversation_id.replace(/-/g, "");
      expect(payload.workspace.working_dir).toBe(
        `/Users/agent/workspace/project/${hex}`,
      );
    });

    // @spec WUP-001 鈥?User-supplied workspace overrides are already absolute
    // (they come from `search_subdirs`), so they must pass through verbatim.
    it("leaves an absolute workingDirOverride untouched", async () => {
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        workingDirOverride: "/Users/jane/projects/foo",
      });

      const [payloadCall] = mockHttpPost.mock.calls;
      const payload = payloadCall[1] as {
        workspace: { working_dir: string };
        worktree: boolean;
      };
      expect(payload.workspace.working_dir).toBe("/Users/jane/projects/foo");
      expect(payload.worktree).toBe(false);
    });

    it("stamps the selected workspace and repository as server-valid conversation tags (#17386, #15598)", async () => {
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        workingDirOverride: "/Users/jane/projects/foo/",
        metadata: {
          selected_repository: "OpenHands/OpenHands",
          selected_branch: "main",
          git_provider: "github",
        },
      });

      const [payloadCall] = mockHttpPost.mock.calls;
      const payload = payloadCall[1] as { tags?: Record<string, string> };
      // Normalized path, under a key the agent-server's `^[a-z0-9]+$`
      // validator accepts (an underscored key would 422 the create).
      expect(payload.tags).toMatchObject({
        [WORKSPACE_TAG_KEY]: "/Users/jane/projects/foo",
        repository: "OpenHands/OpenHands",
        selectedbranch: "main",
        gitprovider: "github",
      });
      for (const key of Object.keys(payload.tags ?? {})) {
        expect(key).toMatch(/^[a-z0-9]+$/);
      }
    });

    it("leaves out tag values longer than the agent-server accepts", async () => {
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        workingDirOverride: `/${"d".repeat(256)}`,
        metadata: {
          selected_repository: `o/${"r".repeat(254)}`,
          selected_branch: "b".repeat(257),
          git_provider: "github",
        },
      });

      const [payloadCall] = mockHttpPost.mock.calls;
      const payload = payloadCall[1] as { tags: Record<string, string> };
      expect(payload.tags.repository).toHaveLength(256);
      expect(payload.tags).not.toHaveProperty("selectedbranch");
      expect(payload.tags).not.toHaveProperty(WORKSPACE_TAG_KEY);
      expect(payload.tags.gitprovider).toBe("github");
    });

    it("sends no workspace tag when no workspace was selected (#17386)", async () => {
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
      });

      const [payloadCall] = mockHttpPost.mock.calls;
      const payload = payloadCall[1] as { tags?: Record<string, string> };
      expect(payload.tags?.[WORKSPACE_TAG_KEY]).toBeUndefined();
    });

    it("honors an explicit new-worktree mode for a selected workspace", async () => {
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        workingDirOverride: "/Users/jane/projects/foo",
        workspaceMode: "new_worktree",
      });

      const [payloadCall] = mockHttpPost.mock.calls;
      const payload = payloadCall[1] as {
        workspace: { working_dir: string };
        worktree: boolean;
      };
      expect(payload.workspace.working_dir).toBe("/Users/jane/projects/foo");
      expect(payload.worktree).toBe(true);
    });

    it("asks for the docker runtime in docker-container mode", async () => {
      const loadWorkspaceHooks = vi.spyOn(HooksService, "loadWorkspaceHooks");
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        workingDirOverride: "/Users/jane/projects/foo",
        workspaceMode: "docker_container",
      });

      const [payloadCall] = mockHttpPost.mock.calls;
      const payload = payloadCall[1] as {
        workspace: { working_dir: string };
        worktree: boolean;
        conversation_runtime?: string;
      };
      expect(payload.workspace.working_dir).toBe("/Users/jane/projects/foo");
      expect(payload.worktree).toBe(false);
      expect(payload.conversation_runtime).toBe("docker");
      // The container cannot see host paths, so no host hooks are loaded.
      expect(loadWorkspaceHooks).not.toHaveBeenCalled();
    });

    it("records a docker conversation started without a workspace", async () => {
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "docker-no-workspace",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      const created = await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        workspaceMode: "docker_container",
      });

      // Hooks and restarts read it to keep the conversation in its container.
      expect(getStoredConversationMetadata(created.id)?.workspace_mode).toBe(
        "docker_container",
      );
    });

    it("asks a server offering both runtimes for the local one in a host mode", async () => {
      server.use(
        http.get("*/server_info", () =>
          HttpResponse.json({
            version: "1.54.0",
            conversation_runtime: "docker",
            available_conversation_runtimes: ["local", "docker"],
          }),
        ),
      );
      clearCachedAgentServerInfo();
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: {
          id: "ignored-server-id",
          created_at: "2024-01-01",
          updated_at: "2024-01-01",
        },
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        workingDirOverride: "/Users/jane/projects/foo",
        workspaceMode: "local_repo",
      });

      const [payloadCall] = mockHttpPost.mock.calls;
      expect(payloadCall[1]).toMatchObject({ conversation_runtime: "local" });
    });
  });

  describe("downloadConversation local branch", () => {
    beforeEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
    });

    afterEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
    });

    it("hits the local /api/file/download-trajectory endpoint with responseType blob when active backend is local", async () => {
      const zipBlob = new Blob(["zip-bytes"], { type: "application/zip" });
      mockHttpGet.mockResolvedValue({ data: zipBlob });

      const result =
        await AgentServerConversationService.downloadConversation("conv-abc");

      expect(mockHttpGet).toHaveBeenCalledWith(
        "/api/file/download-trajectory/conv-abc",
        expect.objectContaining({ responseType: "blob" }),
      );
      expect(result).toBe(zipBlob);
    });
  });

  describe("deleteConversation local branch", () => {
    beforeEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
    });

    afterEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
    });

    it("keeps planning lookup and deletion on the original backend during a switch", async () => {
      const original: Backend = {
        id: "delete-origin",
        kind: "local",
        name: "Original",
        host: "http://original.test",
        apiKey: "original-key",
      };
      const next: Backend = {
        ...original,
        id: "delete-next",
        host: "http://next.test",
        apiKey: "next-key",
      };
      setRegisteredBackends([original, next]);
      setActiveSelection({ backendId: original.id });
      let resolveParent!: (value: unknown) => void;
      mockHttpGet.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveParent = resolve;
        }),
      );
      mockHttpGet.mockResolvedValueOnce({
        data: [
          makeDirectConversation({
            id: "planner",
            tags: { plannerparent: "parent" },
          }),
        ],
      });
      mockHttpDelete.mockResolvedValue({ data: undefined });
      const deletion =
        AgentServerConversationService.deleteConversation("parent");
      setActiveSelection({ backendId: next.id });
      resolveParent({
        data: [
          makeDirectConversation({
            id: "parent",
            sub_conversation_ids: ["planner"],
          }),
        ],
      });
      await deletion;
      expect(mockHttpDelete.mock.calls.map((call) => call[0])).toEqual([
        "/api/conversations/planner",
        "/api/conversations/parent",
      ]);
      expect(
        vi
          .mocked(ConversationClient)
          .mock.calls.map(([options]) => options?.host),
      ).toEqual(expect.arrayContaining([original.host]));
      expect(
        vi
          .mocked(ConversationClient)
          .mock.calls.every(([options]) => options?.host === original.host),
      ).toBe(true);
    });

    it("hits the local /api/conversations/{id} endpoint when active backend is local", async () => {
      mockHttpDelete.mockResolvedValue({ data: undefined });

      await AgentServerConversationService.deleteConversation("conv-abc");

      expect(mockHttpDelete).toHaveBeenCalledWith(
        "/api/conversations/conv-abc",
      );
    });
  });

  describe("conversation update fallbacks", () => {
    it("throws a useful error when repository update cannot reload the conversation", async () => {
      mockHttpGet.mockResolvedValue({ data: [] });

      await expect(
        AgentServerConversationService.updateConversationRepository(
          "missing-conv",
          "OpenHands/agent-canvas",
        ),
      ).rejects.toThrow("Conversation missing-conv was not found");
    });

    it("throws a useful error when title update cannot reload the conversation", async () => {
      mockHttpGet.mockResolvedValue({ data: [] });

      await expect(
        AgentServerConversationService.updateConversationTitle(
          "missing-conv",
          "New title",
        ),
      ).rejects.toThrow("Conversation missing-conv was not found");
    });

    it("normalizes conversation list items with missing timestamps", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          {
            id: "conv-no-timestamps",
            title: "Conversation without timestamps",
          },
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-no-timestamps",
        ]);

      expect(conversation).toMatchObject({
        id: "conv-no-timestamps",
        created_at: "1970-01-01T00:00:00.000Z",
        updated_at: "1970-01-01T00:00:00.000Z",
      });
    });

    it("throws a user-friendly error for unusable conversation list responses", async () => {
      mockHttpGet.mockResolvedValue({ data: [{ title: "missing id" }] });

      await expect(
        AgentServerConversationService.batchGetAppConversations(["missing-id"]),
      ).rejects.toThrow(
        "Unable to load conversations because the selected agent server returned",
      );
    });

    it("reports ids the agent-server does not have as not found instead of malformed", async () => {
      mockHttpGet.mockResolvedValue({
        data: [null, { id: "conv-present", title: "Present" }],
      });

      const conversations =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-gone",
          "conv-present",
        ]);

      expect(conversations[0]).toBeNull();
      expect(conversations[1]).toMatchObject({ id: "conv-present" });
    });

    it("preserves sandbox_status from batchGetAppConversations response", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          {
            id: "conv-paused",
            created_at: "2024-01-01",
            updated_at: "2024-01-01",
            sandbox_status: "PAUSED",
          },
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-paused",
        ]);

      expect(conversation?.sandbox_status).toBe("PAUSED");
    });

    it("preserves sandbox_status from searchConversations response", async () => {
      const searchSpy = vi.fn().mockResolvedValue({
        items: [
          {
            id: "conv-paused-search",
            created_at: "2024-01-01",
            updated_at: "2024-01-01",
            sandbox_status: "PAUSED",
          },
        ],
        next_page_id: null,
      });
      // Only searchConversations is called by the service method under test,
      // so we don't need to reproduce the full client mock object.
      mockConversationClient.mockReturnValue({
        searchConversations: searchSpy,
      });

      const result =
        await AgentServerConversationService.searchConversations(10);

      expect(result.items[0]?.sandbox_status).toBe("PAUSED");
    });

    it("passes sandbox_status null through when field is absent", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          {
            id: "conv-no-status",
            created_at: "2024-01-01",
            updated_at: "2024-01-01",
          },
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-no-status",
        ]);

      expect(conversation?.sandbox_status).toBeNull();
    });

    it("archives a local conversation whose runtime cannot resume", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          {
            id: "legacy-local-conversation",
            created_at: "2024-01-01",
            updated_at: "2024-01-01",
            runtime_info: {
              runtime_status: "missing",
              can_resume: false,
              runtime_error: null,
            },
          },
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "legacy-local-conversation",
        ]);

      expect(conversation?.sandbox_status).toBe("MISSING");
    });

    it("sanitizes malformed optional conversation fields", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          {
            id: "conv-malformed-fields",
            title: "Conversation with malformed fields",
            metrics: {
              accumulated_cost: "1.23",
              max_budget_per_task: 10,
              accumulated_token_usage: {
                prompt_tokens: "123",
                completion_tokens: 4,
              },
            },
            agent: "not an agent object",
            workspace: "not a workspace object",
          },
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-malformed-fields",
        ]);

      expect(conversation?.metrics).toEqual({
        accumulated_cost: null,
        max_budget_per_task: 10,
        accumulated_token_usage: {
          prompt_tokens: 0,
          completion_tokens: 4,
          cache_read_tokens: 0,
          cache_write_tokens: 0,
          context_window: 0,
          per_turn_token: 0,
        },
      });
      expect(conversation?.llm_model).toBeTruthy();
      expect(conversation?.workspace?.working_dir).toBe(
        "/workspace/project/agent-canvas",
      );
    });

    it("preserves the new ACP model fields through the wire normalizer", async () => {
      // Direct adapter tests pass DirectConversationInfo objects in-process
      // and so can't catch the case where the wire-format normalizer
      // (``normalizeAgent`` + ``requireDirectConversationInfo``) drops the
      // newly-added ACP fields. Exercises the full HTTP -> AppConversation
      // path so the chip's model resolution actually has the inputs it
      // needs on a real local-backend fetch.
      mockHttpGet.mockResolvedValue({
        data: [
          {
            id: "conv-acp-model-wire",
            created_at: "2024-01-01",
            updated_at: "2024-01-01",
            agent: {
              kind: "ACPAgent",
              acp_model: "claude-opus-4-7",
              llm: { model: "acp-managed" },
            },
            current_model_id: "claude-opus-4-7",
            current_model_name: "Claude Opus 4.7",
            tags: { acpserver: "claude-code" },
          },
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-acp-model-wire",
        ]);

      // ``current_model_name`` wins the precedence chain in the adapter.
      expect(conversation?.agent_kind).toBe("acp");
      expect(conversation?.llm_model).toBe("Claude Opus 4.7");
    });

    it("carries the models an ACP session reported", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          {
            id: "conv-acp-live-models",
            created_at: "2024-01-01",
            updated_at: "2024-01-01",
            agent: { kind: "ACPAgent", acp_server: "codex" },
            current_model_id: "gpt-6-astra",
            available_models: [
              { model_id: "gpt-6-astra", name: "GPT-6 Astra" },
              { model_id: "gpt-5.6-sol", name: null, description: "fast" },
              { name: "no id" },
            ],
          },
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-acp-live-models",
        ]);

      expect(conversation?.acp_available_models).toEqual([
        { id: "gpt-6-astra", label: "GPT-6 Astra" },
        { id: "gpt-5.6-sol", label: "gpt-5.6-sol" },
      ]);
    });

    it("sources acp_server from the agent when the acpserver tag is absent", async () => {
      // Profile launches don't stamp the ``acpserver`` tag client-side, so the
      // provider identity must survive from ``agent.acp_server`` (SDK #3692)
      // through ``normalizeAgent``. Without it the chip degrades to a generic
      // "ACP" and the in-conversation model picker shows no options (#1571).
      mockHttpGet.mockResolvedValue({
        data: [
          {
            id: "conv-acp-server-from-agent",
            created_at: "2024-01-01",
            updated_at: "2024-01-01",
            agent: {
              kind: "ACPAgent",
              acp_server: "claude-code",
              acp_model: "claude-sonnet-4-5",
              llm: { model: "acp-managed" },
            },
            // No ``acpserver`` tag 鈥?mirrors an agent_profile_id launch.
            tags: {},
          },
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-acp-server-from-agent",
        ]);

      expect(conversation?.agent_kind).toBe("acp");
      expect(conversation?.acp_server).toBe("claude-code");
    });

    it("falls back to acp_model when SDK runtime fields are absent on the wire", async () => {
      // Older agent-servers don't populate ``current_model_*``. The
      // adapter must still surface a model on the chip 鈥?falling through
      // to ``agent.acp_model`` (the Canvas-configured value).
      mockHttpGet.mockResolvedValue({
        data: [
          {
            id: "conv-acp-fallback",
            created_at: "2024-01-01",
            updated_at: "2024-01-01",
            agent: {
              kind: "ACPAgent",
              acp_model: "claude-sonnet-4-6",
              llm: { model: "acp-managed" },
            },
            tags: { acpserver: "claude-code" },
          },
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-acp-fallback",
        ]);

      expect(conversation?.llm_model).toBe("claude-sonnet-4-6");
    });

    it("extracts the acpserver tag from the wire payload for the sidebar chip", async () => {
      // The agent-server stamps ``tags.acpserver`` at conversation create
      // time (see ``buildStartConversationRequest``); the read path
      // must surface it so the conversation card can render the human
      // ACP-agent badge ("Claude Code" / "Codex" / "Gemini CLI").
      mockHttpGet.mockResolvedValue({
        data: [
          {
            id: "conv-acp",
            created_at: "2024-01-01",
            updated_at: "2024-01-01",
            agent: { kind: "ACPAgent", llm: { model: "acp-managed" } },
            tags: { acpserver: "claude-code" },
          },
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-acp",
        ]);

      expect(conversation?.agent_kind).toBe("acp");
      expect(conversation?.acp_server).toBe("claude-code");
    });

    it("drops non-string tag values while preserving the well-typed ones", async () => {
      // The wire field is server-validated to ``Record[str, str]`` but a
      // misbehaving server (or a future schema drift) shouldn't crash the
      // parser 鈥?we drop non-string values and keep the rest so the
      // sidebar still gets whatever good keys made it through.
      mockHttpGet.mockResolvedValue({
        data: [
          {
            id: "conv-malformed-tags",
            created_at: "2024-01-01",
            updated_at: "2024-01-01",
            agent: { kind: "ACPAgent", llm: { model: "acp-managed" } },
            tags: {
              acpserver: "codex",
              numeric: 42,
              nested: { inner: "x" },
              listy: ["a", "b"],
              nully: null,
            },
          },
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-malformed-tags",
        ]);

      expect(conversation?.tags).toEqual({ acpserver: "codex" });
      expect(conversation?.acp_server).toBe("codex");
    });
  });

  describe("switchProfile", () => {
    beforeEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
      mockGetModelRouter.mockResolvedValue({ enabled: true, routes: [] });
    });

    afterEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
    });

    it("adds a local conversation profile as a model-router route and pins it", async () => {
      mockAddModelRouterRoute.mockResolvedValue({
        enabled: true,
        routes: [{ name: "haiku" }],
      });
      mockSwitchModelRouter.mockResolvedValue({ enabled: true });

      await AgentServerConversationService.switchProfile("conv-1", "haiku");

      expect(mockGetModelRouter).toHaveBeenCalledWith("conv-1");
      expect(mockAddModelRouterRoute).toHaveBeenCalledWith(
        "conv-1",
        "haiku",
        "haiku",
      );
      expect(mockSwitchModelRouter).toHaveBeenCalledWith("conv-1", "haiku");
      expect(mockGetProfile).not.toHaveBeenCalled();
      expect(mockSwitchLLM).not.toHaveBeenCalled();
      expect(mockActivateProfile).not.toHaveBeenCalled();
      expect(mockSwitchProfile).not.toHaveBeenCalled();
    });

    it("reuses an existing model-router route when switching to the same profile again", async () => {
      mockGetModelRouter.mockResolvedValue({
        enabled: true,
        routes: [{ name: "haiku" }],
      });
      mockSwitchModelRouter.mockResolvedValue({ enabled: true });

      await AgentServerConversationService.switchProfile("conv-1", "haiku");

      expect(mockAddModelRouterRoute).not.toHaveBeenCalled();
      expect(mockSwitchModelRouter).toHaveBeenCalledWith("conv-1", "haiku");
      expect(mockGetProfile).not.toHaveBeenCalled();
      expect(mockSwitchLLM).not.toHaveBeenCalled();
    });

    it("activates the profile globally when called without a conversationId", async () => {
      mockActivateProfile.mockResolvedValue({
        name: "haiku",
        message: "ok",
        llm_applied: true,
      });

      await AgentServerConversationService.switchProfile(null, "haiku");

      expect(mockActivateProfile).toHaveBeenCalledWith("haiku");
      // Home-page path: don't touch any conversation's LLM.
      expect(mockGetProfile).not.toHaveBeenCalled();
      expect(mockSwitchProfile).not.toHaveBeenCalled();
      expect(mockSwitchLLM).not.toHaveBeenCalled();
    });
  });

  describe("conversation transport and backend routing", () => {
    beforeEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
      setRegisteredBackends([localBackend]);
      setActiveSelection({ backendId: localBackend.id });
    });

    afterEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
    });

    it("sends a local message to the selected runtime and returns the accepted message", async () => {
      mockSendEvent.mockResolvedValue(undefined);

      const result = await AgentServerConversationService.sendMessage(
        "conv-1",
        message,
        {
          conversationUrl: "http://runtime.internal:9000",
          sessionApiKey: "runtime-key",
        },
      );

      expect(mockSendEvent).toHaveBeenCalledWith("conv-1", message, {
        run: true,
      });
      expect(ConversationClient).toHaveBeenCalledWith(
        expect.objectContaining({
          host: "http://runtime.internal:9000",
          apiKey: "runtime-key",
        }),
      );
      expect(result).toEqual(message);
    });

    it("returns no start task for a synchronously-created local conversation", async () => {
      await expect(
        AgentServerConversationService.getStartTask("local-task"),
      ).resolves.toBeNull();
    });

    it("requests a VS Code URL for the conversation workspace", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          makeDirectConversation({
            workspace: { working_dir: "/workspace/repos/canvas" },
          }),
        ],
      });
      mockVSCodeGetUrl.mockResolvedValue("http://localhost:3000/vscode");

      const result = await AgentServerConversationService.getVSCodeUrl(
        "conv-1",
        "http://runtime.internal:9000",
        "runtime-key",
      );

      expect(mockVSCodeGetUrl).toHaveBeenCalledWith({
        baseUrl: window.location.origin,
        workspaceDir: "/workspace/repos/canvas",
      });
      expect(result).toEqual({
        vscode_url: "http://localhost:3000/vscode",
      });
    });

    it("uses the configured working directory when a conversation has no workspace", async () => {
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ workspace: null })],
      });

      await expect(
        AgentServerConversationService.resolveConversationWorkingDir("conv-1"),
      ).resolves.toBe("/workspace/project/agent-canvas");
    });

    it("uses the configured working directory when the conversation is absent", async () => {
      mockHttpGet.mockResolvedValue({ data: [] });

      await expect(
        AgentServerConversationService.resolveConversationWorkingDir(
          "missing-conv",
        ),
      ).resolves.toBe("/workspace/project/agent-canvas");
    });

    it("omits the browser origin when requesting a VS Code URL during SSR", async () => {
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ workspace: null })],
      });
      mockVSCodeGetUrl.mockResolvedValue("http://localhost:3000/vscode");
      const browserWindow = window;
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: undefined,
      });

      try {
        await AgentServerConversationService.getVSCodeUrl("conv-1", undefined);
      } finally {
        Object.defineProperty(globalThis, "window", {
          configurable: true,
          value: browserWindow,
        });
      }

      expect(mockVSCodeGetUrl).toHaveBeenCalledWith({
        baseUrl: undefined,
        workspaceDir: "/workspace/project/agent-canvas",
      });
    });

    it("does not contact a backend for an empty conversation batch", async () => {
      await expect(
        AgentServerConversationService.batchGetAppConversations([]),
      ).resolves.toEqual([]);
      expect(ConversationClient).not.toHaveBeenCalled();
    });

    it("rejects public sharing on a local backend", async () => {
      await expect(
        AgentServerConversationService.updateConversationPublicFlag(
          "conv-1",
          true,
        ),
      ).rejects.toThrow("Public sharing is not available in local mode.");
    });
  });

  describe("conversation response validation and runtime state", () => {
    beforeEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
      setRegisteredBackends([localBackend]);
      setActiveSelection({ backendId: localBackend.id });
    });

    afterEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
    });

    it("rejects a conversation batch that is not a list", async () => {
      mockHttpGet.mockResolvedValue({ data: { id: "conv-1" } });

      await expect(
        AgentServerConversationService.batchGetAppConversations(["conv-1"]),
      ).rejects.toThrow(
        "Unable to load conversations because the selected agent server returned",
      );
    });

    it("resolves an id the agent server does not know to null", async () => {
      // The batch endpoint answers `null` for each id it does not have.
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ id: "conv-1" }), null],
      });

      const conversations =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-1",
          "missing-id",
        ]);

      expect(conversations).toHaveLength(2);
      expect(conversations[0]?.id).toBe("conv-1");
      expect(conversations[1]).toBeNull();
    });

    it.each([
      ["array item", []],
      ["numeric id", { id: 7 }],
      ["blank id", { id: "   " }],
    ])(
      "rejects a malformed conversation list item: %s",
      async (_label, item) => {
        mockHttpGet.mockResolvedValue({ data: [item] });

        await expect(
          AgentServerConversationService.batchGetAppConversations(["conv-1"]),
        ).rejects.toThrow(
          "Unable to load conversations because the selected agent server returned",
        );
      },
    );

    it("normalizes camel-case timestamps and malformed nested optional fields", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          makeDirectConversation({
            id: "  conv-camel  ",
            created_at: undefined,
            updated_at: "   ",
            createdAt: "2026-06-30T10:00:00.000Z",
            updatedAt: "2026-06-30T11:00:00.000Z",
            execution_status: 42,
            metrics: {
              accumulated_cost: 1.5,
              max_budget_per_task: "unlimited",
              accumulated_token_usage: null,
            },
            agent: {
              kind: 7,
              acp_server: 7,
              acp_model: 7,
              llm: "not-an-object",
            },
            workspace: { working_dir: 7 },
            tags: "not-an-object",
            current_model_id: 7,
            current_model_name: 7,
          }),
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-camel",
        ]);

      expect(conversation).toMatchObject({
        id: "conv-camel",
        created_at: "2026-06-30T10:00:00.000Z",
        updated_at: "1970-01-01T00:00:00.000Z",
        execution_status: "idle",
        metrics: {
          accumulated_cost: 1.5,
          max_budget_per_task: null,
          accumulated_token_usage: null,
        },
      });
    });

    it("accepts a legacy list response from conversation search", async () => {
      mockSearchConversations.mockResolvedValue([
        makeDirectConversation({ id: "legacy-conv" }),
      ]);

      const result = await AgentServerConversationService.searchConversations();

      expect(mockSearchConversations).toHaveBeenCalledWith({
        limit: 20,
        page_id: undefined,
        sort_order: "UPDATED_AT_DESC",
      });
      expect(result.items[0]?.id).toBe("legacy-conv");
      expect(result.next_page_id).toBeNull();
    });

    it("preserves the parent conversation link from conversation search", async () => {
      mockSearchConversations.mockResolvedValue([
        makeDirectConversation({
          id: "child-conv",
          parent_conversation_id: "parent-conv",
        }),
      ]);

      const result = await AgentServerConversationService.searchConversations();

      expect(result.items[0]?.parent_conversation_id).toBe("parent-conv");
    });

    it("preserves a string cursor from a paginated conversation search", async () => {
      mockSearchConversations.mockResolvedValue({
        items: [makeDirectConversation({ id: "page-conv" })],
        next_page_id: "next-page",
      });

      const result = await AgentServerConversationService.searchConversations(
        5,
        "current-page",
      );

      expect(result.next_page_id).toBe("next-page");
      expect(mockSearchConversations).toHaveBeenCalledWith({
        limit: 5,
        page_id: "current-page",
        sort_order: "UPDATED_AT_DESC",
      });
    });

    it("keeps healthy and identifiable broken rows when another row is malformed", async () => {
      mockSearchConversations.mockResolvedValue({
        items: [
          null,
          makeDirectConversation({ id: "healthy" }),
          { title: "No ID" },
        ],
        broken_items: [
          {
            id: "damaged",
            title: "Forked conversation",
            reason: "state",
            updated_at: "2099-01-01T00:00:00Z",
          },
        ],
        next_page_id: "next-page",
      });

      const page = await AgentServerConversationService.searchConversations();

      expect(page.items).toMatchObject([
        {
          id: "damaged",
          title: "Forked conversation",
          broken_reason: "state",
          conversation_url: null,
        },
        { id: "healthy" },
      ]);
      expect(page.next_page_id).toBe("next-page");
    });

    it("propagates a backend error during conversation search", async () => {
      const error = new Error("Unauthorized");
      mockSearchConversations.mockRejectedValue(error);

      await expect(
        AgentServerConversationService.searchConversations(),
      ).rejects.toBe(error);
    });

    it.each([
      ["primitive page", "invalid-page"],
      ["missing item list", { items: null, next_page_id: null }],
    ])(
      "rejects a malformed conversation search response: %s",
      async (_label, page) => {
        mockSearchConversations.mockResolvedValue(page);

        await expect(
          AgentServerConversationService.searchConversations(),
        ).rejects.toThrow(
          "Unable to load conversations because the selected agent server returned",
        );
      },
    );

    it("uses safe defaults for a sparse runtime response", async () => {
      mockGetConversation.mockResolvedValue(
        makeDirectConversation({
          title: "   ",
          execution_status: null,
          metrics: {
            accumulated_cost: null,
            max_budget_per_task: null,
            accumulated_token_usage: null,
          },
          stats: null,
        }),
      );

      const result =
        await AgentServerConversationService.getRuntimeConversation(
          "conv-1",
          undefined,
        );

      expect(result).toMatchObject({
        id: "conv-1",
        title: "Conversation conv-",
        status: "idle",
        stats: { usage_to_metrics: {} },
        max_budget_per_run: null,
      });
    });

    it("preserves valid runtime status, title, metrics, and stats", async () => {
      const stats = { usage_to_metrics: { agent: { model_name: "gpt-5" } } };
      mockGetConversation.mockResolvedValue(
        makeDirectConversation({
          title: "Running conversation",
          execution_status: "running",
          max_budget_per_run: 5,
          metrics: {
            accumulated_cost: 2,
            max_budget_per_task: 10,
            accumulated_token_usage: {
              prompt_tokens: 5,
              completion_tokens: 4,
              cache_read_tokens: 3,
              cache_write_tokens: 2,
              context_window: 100,
              per_turn_token: 9,
            },
          },
          stats,
        }),
      );

      const result =
        await AgentServerConversationService.getRuntimeConversation(
          "conv-1",
          "http://runtime.internal:9000",
          "runtime-key",
        );

      expect(result).toMatchObject({
        title: "Running conversation",
        status: "running",
        max_budget_per_run: 5,
        metrics: {
          accumulated_cost: 2,
          max_budget_per_task: 10,
          accumulated_token_usage: {
            prompt_tokens: 5,
            completion_tokens: 4,
            cache_read_tokens: 3,
            cache_write_tokens: 2,
            context_window: 100,
            per_turn_token: 9,
          },
        },
        stats,
      });
    });

    it("maps an unknown runtime status to idle", async () => {
      mockGetConversation.mockResolvedValue(
        makeDirectConversation({ execution_status: "future-status" }),
      );

      const result =
        await AgentServerConversationService.getRuntimeConversation(
          "conv-1",
          undefined,
        );

      expect(result.status).toBe("idle");
    });

    // @spec #17924 鈥?The hooks dialog reads the conversation's workspace hooks.
    describe("getHooks", () => {
      // POST /api/hooks as the agent-server serializes it: every event key,
      // and every HookDefinition field with its default.
      const workspaceHookConfig = {
        pre_tool_use: [
          {
            matcher: "terminal",
            hooks: [
              {
                type: "command",
                name: null,
                command: "true",
                prompt: null,
                system_prompt: null,
                tools: [],
                timeout: 10,
                max_iterations: 3,
                async: false,
              },
            ],
          },
        ],
        post_tool_use: [],
        user_prompt_submit: [],
        session_start: [],
        session_end: [],
        stop: [],
      };

      function serveWorkspaceHooks(body: object, status = 200) {
        const projectDirs: unknown[] = [];
        server.use(
          http.post("*/api/hooks", async ({ request }) => {
            const { project_dir: projectDir } = (await request.json()) as {
              project_dir?: unknown;
            };
            projectDirs.push(projectDir);
            return HttpResponse.json(body, { status });
          }),
        );
        return projectDirs;
      }

      beforeEach(() => {
        clearCachedAgentServerInfo();
      });

      it("lists the hooks of the workspace the conversation was started in", async () => {
        setStoredConversationMetadata("conv-1", {
          selected_repository: null,
          selected_branch: null,
          git_provider: null,
          selected_workspace: "/home/user/qa-hooks-repo",
          workspace_mode: "new_worktree",
        });
        const projectDirs = serveWorkspaceHooks({
          hook_config: workspaceHookConfig,
        });

        await expect(
          AgentServerConversationService.getHooks("conv-1"),
        ).resolves.toEqual({
          hooks: [
            {
              event_type: "pre_tool_use",
              matchers: [
                {
                  matcher: "terminal",
                  hooks: [
                    {
                      type: "command",
                      command: "true",
                      timeout: 10,
                      async: false,
                    },
                  ],
                },
              ],
            },
          ],
        });
        // The workspace root, not the per-conversation worktree.
        expect(projectDirs).toEqual(["/home/user/qa-hooks-repo"]);
      });

      it("reads the backend workspace root for a conversation without an attached workspace", async () => {
        const projectDirs = serveWorkspaceHooks({ hook_config: null });

        await expect(
          AgentServerConversationService.getHooks("conv-1"),
        ).resolves.toEqual({ hooks: [] });
        expect(projectDirs).toEqual(["/workspace/project/agent-canvas"]);
      });

      it("rejects when the agent-server cannot load the workspace hooks", async () => {
        serveWorkspaceHooks({ detail: "Internal Server Error" }, 500);

        await expect(
          AgentServerConversationService.getHooks("conv-1"),
        ).rejects.toThrow();
      });

      it("resolves to no hooks without a request when there is no conversation id or local backend", async () => {
        const projectDirs = serveWorkspaceHooks({
          hook_config: workspaceHookConfig,
        });

        await expect(
          AgentServerConversationService.getHooks(""),
        ).resolves.toEqual({ hooks: [] });
        expect(projectDirs).toEqual([]);
      });
    });

    it("normalizes dot segments while keeping a requested file inside the workspace", async () => {
      const encoded = new TextEncoder().encode("plan").buffer;
      mockHttpGet.mockImplementation((url: string) =>
        Promise.resolve({
          data:
            url === "/api/conversations" ? [makeDirectConversation()] : encoded,
        }),
      );

      await expect(
        AgentServerConversationService.readConversationFile(
          "conv-1",
          "/workspace/project/agent-canvas/./notes/../PLAN.md",
        ),
      ).resolves.toBe("plan");
      expect(mockHttpGet).toHaveBeenLastCalledWith(
        "/api/file/download",
        expect.objectContaining({
          params: { path: "/workspace/project/agent-canvas/PLAN.md" },
        }),
      );
    });

    it.each([
      ["relative file path", "PLAN.md", "/workspace/project/agent-canvas"],
      ["root traversal", "/../secrets.txt", "/workspace/project/agent-canvas"],
      ["relative workspace", "/workspace/project/PLAN.md", "workspace/project"],
    ])(
      "rejects an unsafe path caused by a %s",
      async (_label, filePath, workingDir) => {
        mockHttpGet.mockResolvedValue({
          data: [
            makeDirectConversation({ workspace: { working_dir: workingDir } }),
          ],
        });

        await expect(
          AgentServerConversationService.readConversationFile(
            "conv-1",
            filePath,
          ),
        ).rejects.toThrow(
          "Conversation file path must stay inside the workspace",
        );
      },
    );
  });

  describe("conversation lifecycle updates and branching", () => {
    beforeEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
      setRegisteredBackends([localBackend]);
      setActiveSelection({ backendId: localBackend.id });
    });

    afterEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
    });

    it("hydrates repository selections after updating a conversation", async () => {
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ id: "conv-repo" })],
      });

      const first =
        await AgentServerConversationService.updateConversationRepository(
          "conv-repo",
          "OpenHands/agent-canvas",
          "main",
          "github",
        );
      const second =
        await AgentServerConversationService.updateConversationRepository(
          "conv-repo",
          "OpenHands/software-agent-sdk",
          undefined,
          undefined,
        );

      expect(first).toMatchObject({
        selected_repository: "OpenHands/agent-canvas",
        selected_branch: "main",
        git_provider: "github",
      });
      expect(second).toMatchObject({
        selected_repository: "OpenHands/software-agent-sdk",
        selected_branch: null,
        git_provider: null,
      });
    });

    it("clears repository selections from a conversation", async () => {
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ id: "conv-repo" })],
      });
      await AgentServerConversationService.updateConversationRepository(
        "conv-repo",
        "OpenHands/agent-canvas",
        "main",
        "github",
      );

      const result =
        await AgentServerConversationService.updateConversationRepository(
          "conv-repo",
          null,
        );

      expect(result).toMatchObject({
        selected_repository: null,
        selected_branch: null,
        git_provider: null,
      });
    });

    it("returns the refreshed conversation after updating its title", async () => {
      mockUpdateConversation.mockResolvedValue(undefined);
      mockHttpGet.mockResolvedValue({
        data: [
          makeDirectConversation({ id: "conv-title", title: "New title" }),
        ],
      });

      const result =
        await AgentServerConversationService.updateConversationTitle(
          "conv-title",
          "New title",
        );

      expect(mockUpdateConversation).toHaveBeenCalledWith("conv-title", {
        title: "New title",
      });
      expect(result.title).toBe("New title");
    });

    it("persists a selected repository when creating a local conversation", async () => {
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: makeDirectConversation({ id: "conv-created" }),
      });

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        initialUserMsg: "Inspect the repository",
        metadata: {
          selected_repository: "OpenHands/agent-canvas",
          selected_branch: "main",
          git_provider: "github",
        },
      });
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ id: "conv-created" })],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-created",
        ]);
      expect(conversation).toMatchObject({
        selected_repository: "OpenHands/agent-canvas",
        selected_branch: "main",
        git_provider: "github",
        selected_workspace: null,
      });
    });

    it("fails if the local backend disappears while a conversation is being created", async () => {
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockImplementation(async () => {
        setRegisteredBackends([]);
        return { data: makeDirectConversation({ id: "conv-created" }) };
      });

      await expect(
        AgentServerConversationService.createConversation({
          agentProfileId: "profile-1",
        }),
      ).rejects.toThrow("No backend is configured");
    });

    it("forks at an event, keeps the supplied title, and carries repository metadata", async () => {
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ id: "source-conv" })],
      });
      await AgentServerConversationService.updateConversationRepository(
        "source-conv",
        "OpenHands/agent-canvas",
        "main",
        "github",
      );
      const fork = makeDirectConversation({ id: "fork-conv" });
      mockForkConversation.mockResolvedValue(fork);

      await expect(
        AgentServerConversationService.forkConversation(
          "source-conv",
          "event-7",
          "Investigation branch",
        ),
      ).resolves.toEqual(fork);
      expect(mockForkConversation).toHaveBeenCalledWith("source-conv", {
        from_event_id: "event-7",
        title: "Investigation branch",
      });

      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ id: "fork-conv" })],
      });
      const [forkConversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "fork-conv",
        ]);
      expect(forkConversation).toMatchObject({
        selected_repository: "OpenHands/agent-canvas",
        selected_branch: "main",
      });
    });

    it("forks without optional title or source metadata", async () => {
      const fork = makeDirectConversation({ id: "fork-conv" });
      mockForkConversation.mockResolvedValue(fork);

      await AgentServerConversationService.forkConversation(
        "source-without-metadata",
        "event-root",
      );

      expect(mockForkConversation).toHaveBeenCalledWith(
        "source-without-metadata",
        { from_event_id: "event-root" },
      );
    });

    it("returns an event parent id and treats a root event as parentless", async () => {
      mockGetEvent
        .mockResolvedValueOnce({ parent_id: "parent-event" })
        .mockResolvedValueOnce({ parent_id: null });

      await expect(
        AgentServerConversationService.getEventParentId("conv-1", "event-2"),
      ).resolves.toBe("parent-event");
      await expect(
        AgentServerConversationService.getEventParentId("conv-1", "event-1"),
      ).resolves.toBeUndefined();
    });

    it("switches an ACP model directly on a local conversation", async () => {
      mockSwitchAcpModel.mockResolvedValue(undefined);

      await AgentServerConversationService.switchAcpModel(
        "conv-1",
        "claude-sonnet-4-6",
      );

      expect(mockSwitchAcpModel).toHaveBeenCalledWith(
        "conv-1",
        "claude-sonnet-4-6",
      );
    });
  });

  describe("mutation-strengthened conversation contracts", () => {
    const metadataStorageKey = "openhands-agent-server-conversation-metadata";
    const invalidResponseMessage =
      "Unable to load conversations because the selected agent server returned " +
      "data this UI does not understand. Check the backend URL/session key and " +
      "update the agent server if needed.";

    const arrangeLocalCreate = (conversationId: string) => {
      mockGetSettings.mockResolvedValue({
        agent_settings: { llm: { model: "gpt-4o" } },
        conversation_settings: {},
      });
      mockGetSettingsForConversation.mockResolvedValue({
        agentSettings: { llm: { model: "gpt-4o" } },
        conversationSettings: {},
        secretsEncrypted: true,
      });
      mockHttpPost.mockResolvedValue({
        data: makeDirectConversation({
          id: conversationId,
          created_at: "2026-07-02T10:00:00.000Z",
          updated_at: "2026-07-02T10:01:00.000Z",
        }),
      });
    };

    beforeEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
      setRegisteredBackends([localBackend]);
      setActiveSelection({ backendId: localBackend.id });
    });

    afterEach(() => {
      window.localStorage.clear();
      __resetActiveStoreForTests();
    });

    it("preserves snake-case timestamps and the OpenHands model from the wire response", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          makeDirectConversation({
            created_at: "2026-06-01T09:00:00.000Z",
            updated_at: "2026-06-01T09:15:00.000Z",
            agent: {
              kind: "Agent",
              llm: { model: "openhands/custom-model" },
            },
          }),
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-1",
        ]);

      expect(conversation).toMatchObject({
        created_at: "2026-06-01T09:00:00.000Z",
        updated_at: "2026-06-01T09:15:00.000Z",
        llm_model: "openhands/custom-model",
      });
    });

    it("uses the camel-case updated timestamp when the snake-case field is absent", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          makeDirectConversation({
            updated_at: undefined,
            updatedAt: "2026-06-01T09:30:00.000Z",
          }),
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-1",
        ]);

      expect(conversation?.updated_at).toBe("2026-06-01T09:30:00.000Z");
    });

    it("does not surface a malformed non-string ACP server tag", async () => {
      mockHttpGet.mockResolvedValue({
        data: [
          makeDirectConversation({
            agent: { kind: "ACPAgent", llm: { model: "acp-managed" } },
            tags: { acpserver: 42 },
          }),
        ],
      });

      const [conversation] =
        await AgentServerConversationService.batchGetAppConversations([
          "conv-1",
        ]);

      expect(conversation?.agent_kind).toBe("acp");
      expect(conversation?.acp_server).toBeNull();
    });

    it("returns the complete validation error for a null search response", async () => {
      mockSearchConversations.mockResolvedValue(null);

      await expect(
        AgentServerConversationService.searchConversations(),
      ).rejects.toEqual(new Error(invalidResponseMessage));
    });

    it("drops a non-string pagination cursor", async () => {
      mockSearchConversations.mockResolvedValue({
        items: [],
        next_page_id: 17,
      });

      await expect(
        AgentServerConversationService.searchConversations(),
      ).resolves.toEqual({ items: [], next_page_id: null });
    });

    it("allows an explicit path equal to the local workspace root", async () => {
      const encoded = new TextEncoder().encode("workspace root").buffer;
      mockHttpGet.mockImplementation((url: string) =>
        Promise.resolve({
          data:
            url === "/api/conversations" ? [makeDirectConversation()] : encoded,
        }),
      );

      await expect(
        AgentServerConversationService.readConversationFile(
          "conv-1",
          "/workspace/project/agent-canvas",
        ),
      ).resolves.toBe("workspace root");
      expect(mockHttpGet).toHaveBeenLastCalledWith(
        "/api/file/download",
        expect.objectContaining({
          params: { path: "/workspace/project/agent-canvas" },
        }),
      );
    });

    it("returns the complete local start task and persists an attached workspace", async () => {
      arrangeLocalCreate("conv-created");
      const plugins = [
        { source: "github:OpenHands/example-plugin", ref: "v1" },
      ];

      const result = await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
        initialUserMsg: "Inspect the repository",
        plugins,
        workingDirOverride: "/Users/jane/projects/canvas",
      });

      expect(result).toEqual({
        id: "conv-created",
        created_by_user_id: null,
        status: "READY",
        detail: null,
        app_conversation_id: "conv-created",
        agent_server_url: "http://localhost:54928",
        request: {
          initial_message: {
            role: "user",
            content: [{ type: "text", text: "Inspect the repository" }],
            run: true,
          },
          plugins,
        },
        created_at: "2026-07-02T10:00:00.000Z",
        updated_at: "2026-07-02T10:01:00.000Z",
      });
      expect(getStoredConversationMetadata("conv-created")).toEqual({
        selected_repository: null,
        selected_branch: null,
        git_provider: null,
        selected_workspace: "/Users/jane/projects/canvas",
        workspace_mode: "local_repo",
      });
    });

    it("does not persist empty metadata for a conversation without a selected source", async () => {
      arrangeLocalCreate("conv-unselected");

      await AgentServerConversationService.createConversation({
        agentProfileId: "profile-1",
      });

      expect(getStoredConversationMetadata("conv-unselected")).toBeNull();
      expect(window.localStorage.getItem(metadataStorageKey)).toBeNull();
    });

    it("preserves attached-workspace metadata while selecting a repository", async () => {
      setStoredConversationMetadata("conv-repo", {
        selected_repository: null,
        selected_branch: null,
        git_provider: null,
        selected_workspace: "/Users/jane/projects/canvas",
        workspace_mode: "local_repo",
      });
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ id: "conv-repo" })],
      });

      const result =
        await AgentServerConversationService.updateConversationRepository(
          "conv-repo",
          "OpenHands/agent-canvas",
          "main",
          "github",
        );

      expect(result.selected_workspace).toBe("/Users/jane/projects/canvas");
      expect(getStoredConversationMetadata("conv-repo")).toEqual({
        selected_repository: "OpenHands/agent-canvas",
        selected_branch: "main",
        git_provider: "github",
        selected_workspace: "/Users/jane/projects/canvas",
        workspace_mode: "local_repo",
      });
    });

    it("removes all source metadata when the selected repository is cleared", async () => {
      setStoredConversationMetadata("conv-repo", {
        selected_repository: "OpenHands/agent-canvas",
        selected_branch: "main",
        git_provider: "github",
        selected_workspace: "/Users/jane/projects/canvas",
        workspace_mode: "local_repo",
      });
      mockHttpGet.mockResolvedValue({
        data: [makeDirectConversation({ id: "conv-repo" })],
      });

      const result =
        await AgentServerConversationService.updateConversationRepository(
          "conv-repo",
          null,
        );

      expect(result.selected_repository).toBeNull();
      expect(result.selected_workspace).toBeNull();
      expect(getStoredConversationMetadata("conv-repo")).toBeNull();
    });

    it("does not persist an empty metadata record when forking a conversation without source metadata", async () => {
      mockForkConversation.mockResolvedValue(
        makeDirectConversation({ id: "fork-without-metadata" }),
      );

      await AgentServerConversationService.forkConversation(
        "source-without-metadata",
        "event-root",
      );

      expect(getStoredConversationMetadata("fork-without-metadata")).toBeNull();
      expect(window.localStorage.getItem(metadataStorageKey)).toBeNull();
    });
  });
});
