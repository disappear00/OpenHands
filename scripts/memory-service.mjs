import { isAbsolute, join, resolve } from "node:path";
import { existsSync } from "node:fs";

const DEFAULT_PORT = 18002;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function number(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535 ? parsed : fallback;
}

export function resolveMemoryLaunch(config = {}, env = process.env) {
  const enabled = String(env.OH_MEMORY_ENABLED ?? config.enabled ?? "false").toLowerCase() === "true";
  const host = env.OH_MEMORY_HOST ?? config.host ?? "127.0.0.1";
  if (!LOOPBACK.has(host)) throw new Error("Memory service must bind to loopback");
  const rootDir = resolve(config.rootDir ?? process.cwd());
  const stateDir = resolve(env.OH_MEMORY_STATE_DIR ?? config.stateDir ?? join(rootDir, ".openhands-memory"));
  const workspaceEntry = join(rootDir, "packages", "agent-memory", "src", "main.mjs");
  const entryPath = env.OH_MEMORY_ENTRY ?? config.entryPath ?? (existsSync(workspaceEntry) ? workspaceEntry : null);
  if (enabled && (!entryPath || !isAbsolute(entryPath))) throw new Error("Enabled memory service requires an absolute entryPath");
  return { enabled, entryPath: enabled ? entryPath : null, host, port: number(env.OH_MEMORY_PORT ?? config.port, DEFAULT_PORT), stateDir };
}

export async function startManagedMemory(config, { spawnService, registerShutdownHook }) {
  const launch = resolveMemoryLaunch(config, config.env ?? process.env);
  if (!launch.enabled) return { ready: false, url: null };
  let service;
  try {
    let readyResolve;
    const ready = new Promise((resolveReady) => { readyResolve = resolveReady; });
    service = await spawnService({ ...launch, onReady: (value) => readyResolve(value) });
    const endpoint = await Promise.race([ready, new Promise((resolveReady) => setTimeout(() => resolveReady(null), 15000))]);
    if (!endpoint?.url) {
      await service?.stop?.();
      return { ready: false, url: null };
    }
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      await service.stop();
    };
    registerShutdownHook(stop);
    return { ready: true, url: endpoint.url };
  } catch {
    await service?.stop?.().catch(() => undefined);
    return { ready: false, url: null };
  }
}
