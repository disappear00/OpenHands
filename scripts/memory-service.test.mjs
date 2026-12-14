import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startManagedMemory } from "./memory-service.mjs";

test("startManagedMemory preserves collector launch arguments", async () => {
  let received;
  const result = await startManagedMemory(
    {
      enabled: true,
      entryPath: "C:/memory/main.mjs",
      port: 18002,
      agentServerUrl: "http://127.0.0.1:18000",
      agentServerKey: "session-key",
      agentServerTimeZone: "Asia/Shanghai",
      approvedRoots: ["C:/workspace"],
      captureAllWorkspaces: true,
      env: { OH_MEMORY_ENABLED: "true" },
    },
    {
      spawnService: async (launch) => {
        received = launch;
        launch.onReady({ url: "http://127.0.0.1:18002" });
        return { stop: async () => {} };
      },
      registerShutdownHook: () => {},
    },
  );

  assert.equal(result.ready, true);
  assert.equal(received.agentServerUrl, "http://127.0.0.1:18000");
  assert.equal(received.agentServerKey, "session-key");
  assert.equal(received.agentServerTimeZone, "Asia/Shanghai");
  assert.deepEqual(received.approvedRoots, ["C:/workspace"]);
  assert.equal(received.captureAllWorkspaces, true);
});

test("startManagedMemory pairs a managed companion when it reports pairing metadata", async () => {
  let pairInput;
  const result = await startManagedMemory(
    {
      enabled: true,
      entryPath: "C:/memory/main.mjs",
      port: 18002,
      env: { OH_MEMORY_ENABLED: "true" },
    },
    {
      spawnService: async (launch) => {
        launch.onReady({
          url: "http://127.0.0.1:18002",
          pairCodePath: "C:/memory/pairing-code.txt",
        });
        return { stop: async () => {} };
      },
      pairService: async (input) => {
        pairInput = input;
        return "admin-session-token";
      },
      registerShutdownHook: () => {},
    },
  );

  assert.deepEqual(pairInput, {
    url: "http://127.0.0.1:18002",
    pairCodePath: "C:/memory/pairing-code.txt",
  });
  assert.equal(result.adminToken, "admin-session-token");
});

test("resolveMemoryLaunch preserves managed local origins", async () => {
  const { resolveMemoryLaunch } = await import("./memory-service.mjs");
  const launch = resolveMemoryLaunch(
    {
      rootDir: "C:/project",
      entryPath: "C:/project/packages/agent-memory/src/main.mjs",
      allowedOrigins: ["http://localhost:8000", "http://127.0.0.1:8000"],
    },
    { OH_MEMORY_ENABLED: "true" },
  );

  assert.deepEqual(launch.allowedOrigins, [
    "http://localhost:8000",
    "http://127.0.0.1:8000",
  ]);
});

test("resolveMemoryLaunch finds the packaged companion path", async () => {
  const rootDir = mkdtempSync(join(tmpdir(), "memory-launch-"));
  try {
    const entryPath = join(rootDir, "agent-memory", "src", "main.mjs");
    mkdirSync(join(rootDir, "agent-memory", "src"), { recursive: true });
    writeFileSync(entryPath, "");

    const launch = (await import("./memory-service.mjs")).resolveMemoryLaunch(
      { rootDir },
      { OH_MEMORY_ENABLED: "true" },
    );

    assert.equal(launch.entryPath, entryPath);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});
