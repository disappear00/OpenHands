import { describe, expect, it, vi } from "vitest";
import {
  resolveMemoryLaunch,
  startManagedMemory,
} from "../../scripts/memory-service.mjs";

describe("managed memory lifecycle", () => {
  it.each([
    ["default", {}, true],
    ["disabled", { OH_MEMORY_ENABLED: "false" }, false],
    [
      "backend-only",
      {
        OH_MEMORY_ENABLED: "true",
        OH_MEMORY_PORT: "18002",
        OH_MEMORY_ENTRY: "/repo/memory.mjs",
      },
      true,
    ],
  ])("resolves %s launch state", (_name, env, enabled) => {
    const result = resolveMemoryLaunch(
      { rootDir: "/repo", stateDir: "/state", entryPath: "/repo/memory.mjs" },
      env,
    );
    expect(result.enabled).toBe(enabled);
    expect(result.port).toBe(18002);
  });

  it("rejects non-loopback memory bindings and preserves isolated state", () => {
    expect(() =>
      resolveMemoryLaunch(
        { rootDir: "/repo", host: "0.0.0.0", entryPath: "/repo/memory.mjs" },
        { OH_MEMORY_ENABLED: "true" },
      ),
    ).toThrow(/loopback/);
    expect(
      resolveMemoryLaunch(
        {
          rootDir: "/repo",
          stateDir: "/state/custom",
          entryPath: "/repo/memory.mjs",
        },
        { OH_MEMORY_ENABLED: "true" },
      ).stateDir.replaceAll("\\", "/"),
    ).toMatch(/state\/custom$/);
  });

  it("defaults to the in-repository workspace entry when no sibling path is configured", () => {
    const result = resolveMemoryLaunch(
      { rootDir: process.cwd(), enabled: true },
      {},
    );
    expect(result.entryPath?.replaceAll("\\", "/")).toMatch(
      /packages\/agent-memory\/src\/main\.mjs$/,
    );
  });

  it("waits for readiness, registers an independent shutdown hook, and stops once", async () => {
    const stop = vi.fn(async () => {});
    const spawnService = vi.fn(async ({ onReady }) => {
      await onReady({ url: "http://127.0.0.1:18002" });
      return { stop };
    });
    const registerShutdownHook = vi.fn();
    const result = await startManagedMemory(
      {
        rootDir: "/repo",
        stateDir: "/state",
        enabled: true,
        entryPath: "/repo/memory.mjs",
      },
      { spawnService, registerShutdownHook },
    );
    expect(result).toEqual({
      ready: true,
      url: "http://127.0.0.1:18002",
      adminToken: null,
      readerCredentialFile: null,
    });
    expect(registerShutdownHook).toHaveBeenCalledTimes(1);
    await registerShutdownHook.mock.calls[0][0]();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("reports unavailable after a failed initial readiness without restarting the whole stack", async () => {
    const registerShutdownHook = vi.fn();
    const result = await startManagedMemory(
      {
        rootDir: "/repo",
        stateDir: "/state",
        enabled: true,
        entryPath: "/repo/memory.mjs",
      },
      {
        spawnService: async () => {
          throw new Error("port busy");
        },
        registerShutdownHook,
      },
    );
    expect(result).toEqual({ ready: false, url: null });
    expect(registerShutdownHook).not.toHaveBeenCalled();
  });
});
