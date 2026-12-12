import { describe, expect, it } from "vitest";
import {
  bootstrapManagedMemorySession,
  getManagedMemoryAdminToken,
  getManagedMemoryRuntimeConfig,
} from "./memory-service.api";

describe("bootstrapManagedMemorySession", () => {
  it("refreshes a stale managed token for the current session", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };

    bootstrapManagedMemorySession("managed-token", storage);
    expect(values.get("openhands-memory-admin-token")).toBe("managed-token");

    bootstrapManagedMemorySession("new-token", storage);
    expect(values.get("openhands-memory-admin-token")).toBe("new-token");
  });
  it("uses launcher-injected Memory configuration in static builds without embedding tokens in assets", () => {
    const target = window as Window & {
      __AGENT_CANVAS_MEMORY_RUNTIME_CONFIG__?: string;
    };
    target.__AGENT_CANVAS_MEMORY_RUNTIME_CONFIG__ = JSON.stringify({
      VITE_MEMORY_ADMIN_TOKEN: "synthetic-runtime-token",
      VITE_MEMORY_ENDPOINT: "http://127.0.0.1:24000/api/agent-memory/v1",
    });
    expect(getManagedMemoryAdminToken()).toBe("synthetic-runtime-token");
    target.__AGENT_CANVAS_MEMORY_RUNTIME_CONFIG__ = "not-json";
    expect(getManagedMemoryRuntimeConfig()).toBeNull();
    delete target.__AGENT_CANVAS_MEMORY_RUNTIME_CONFIG__;
  });
});
