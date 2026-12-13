import { afterEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "#/mocks/node";
import { ensureMichoIdentity } from "./micho-identity.api";
import {
  MEMORY_ADMIN_TOKEN_KEY,
  MEMORY_SERVICE_ENDPOINT,
  clearMemoryAdminSession,
} from "./memory-service.api";
import {
  getActiveBackend,
  getActiveSelection,
  getRegisteredBackends,
  setActiveSelection,
  setRegisteredBackends,
} from "#/api/backend-registry/active-store";

const endpoint = `${new URL(MEMORY_SERVICE_ENDPOINT).origin}/api/agent-memory/v1`;
describe("Micho role identity", () => {
  afterEach(() => clearMemoryAdminSession());

  it("retains a renamed role rather than replacing it with a same-name profile, without creating a session", async () => {
    sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, "synthetic-admin");
    const identity = {
      backendId: getActiveBackend().backend.id,
      profileId: "original",
      updatedAt: "2026-12-13T12:00:00Z",
    };
    const profile = {
      id: "original",
      name: "renamed",
      agent_kind: "openhands",
      llm_profile_ref: "original-model",
      tools: [],
      public_skills: [],
      disabled_skills: [],
      mcp_server_refs: ["agent-memory"],
      tool_concurrency_limit: 1,
    };
    const writes: unknown[] = [];
    let creates = 0;
    server.use(
      http.get(`${endpoint}/healthz`, () =>
        HttpResponse.json({ protocolVersion: 1 }),
      ),
      http.get(`${endpoint}/companion/identity`, () =>
        HttpResponse.json(identity),
      ),
      http.put(`${endpoint}/companion/identity`, async ({ request }) => {
        const input = await request.json();
        writes.push(input);
        return HttpResponse.json(input);
      }),
      http.get("*/api/agent-profiles", () =>
        HttpResponse.json({
          profiles: [profile, { ...profile, id: "namesake", name: "micho" }],
          active_agent_profile_id: null,
        }),
      ),
      http.get("*/api/agent-profiles/default", () =>
        HttpResponse.json({
          profile: { ...profile, id: "default", name: "default" },
        }),
      ),
      http.get("*/api/agent-profiles/renamed", () =>
        HttpResponse.json({ profile }),
      ),
      http.post("*/api/agent-profiles/renamed", () =>
        HttpResponse.json({
          id: "original",
          name: "renamed",
          message: "saved",
        }),
      ),
      http.post("*/api/conversations", () => {
        creates++;
        return HttpResponse.json({});
      }),
    );

    const result = await ensureMichoIdentity();

    expect(result.identity).toEqual(identity);
    expect(result.profile.name).toBe("renamed");
    expect(writes).toEqual([identity]);
    expect(creates).toBe(0);
  });

  it.each(["foreign-owner", "backend-switch"])(
    "refuses %s before configuring a profile or writing identity",
    async (mode) => {
      sessionStorage.setItem(MEMORY_ADMIN_TOKEN_KEY, "synthetic-admin");
      const backends = getRegisteredBackends(),
        selection = getActiveSelection();
      let profiles = 0,
        writes = 0;
      try {
        setRegisteredBackends([
          ...backends,
          {
            id: "foreign",
            name: "Other",
            kind: "local",
            host: "http://127.0.0.1:29999",
            apiKey: "synthetic",
          },
        ]);
        server.use(
          http.get(`${endpoint}/healthz`, () =>
            HttpResponse.json({ protocolVersion: 1 }),
          ),
          http.get(`${endpoint}/companion/identity`, () => {
            if (mode === "backend-switch") {
              setActiveSelection({ backendId: "foreign", orgId: null });
              return HttpResponse.json(null);
            }
            return HttpResponse.json({
              profileId: "foreign-profile",
              backendId: "foreign",
              updatedAt: "2026-12-13T12:00:00Z",
            });
          }),
          http.get("*/api/agent-profiles", () => {
            profiles++;
            return HttpResponse.json({ profiles: [] });
          }),
          http.put(`${endpoint}/companion/identity`, () => {
            writes++;
            return HttpResponse.json({});
          }),
        );

        await expect(ensureMichoIdentity()).rejects.toThrow();

        expect(profiles).toBe(0);
        expect(writes).toBe(0);
      } finally {
        setRegisteredBackends(backends);
        setActiveSelection(selection);
      }
    },
  );
});
