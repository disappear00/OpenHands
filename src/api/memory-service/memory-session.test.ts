import { describe, expect, it } from "vitest";
import { bootstrapManagedMemorySession } from "./memory-service.api";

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
});
