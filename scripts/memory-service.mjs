import { dirname, isAbsolute, join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { request as httpRequest } from "node:http";

const DEFAULT_PORT = 18002;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

async function pairManagedMemory({ url, pairCodePath }) {
  let code;
  try {
    code = (await readFile(pairCodePath, "utf8")).trim();
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    for (const name of await readdir(dirname(pairCodePath))) {
      if (!name.endsWith(".credential.json")) continue;
      const credential = JSON.parse(
        await readFile(join(dirname(pairCodePath), name), "utf8"),
      );
      if (credential.role === "admin" && typeof credential.token === "string") {
        return credential.token;
      }
    }
    throw error;
  }
  const result = await new Promise((resolveResult, reject) => {
    const request = httpRequest(
      `${url}/api/agent-memory/v1/pair`,
      { method: "POST", headers: { "content-type": "application/json" } },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => {
          if (response.statusCode !== 200) {
            reject(new Error(`Memory pairing failed (${response.statusCode})`));
            return;
          }
          try {
            resolveResult(JSON.parse(body));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on("error", reject);
    request.end(JSON.stringify({ code }));
  });
  if (typeof result?.token !== "string" || !result.token) {
    throw new Error("Memory pairing returned no session token");
  }
  return result.token;
}

function number(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535
    ? parsed
    : fallback;
}

export function resolveMemoryLaunch(config = {}, env = process.env) {
  const enabled =
    String(env.OH_MEMORY_ENABLED ?? config.enabled ?? "true").toLowerCase() ===
    "true";
  const host = env.OH_MEMORY_HOST ?? config.host ?? "127.0.0.1";
  if (!LOOPBACK.has(host))
    throw new Error("Memory service must bind to loopback");
  const rootDir = resolve(config.rootDir ?? process.cwd());
  const stateDir = resolve(
    env.OH_MEMORY_STATE_DIR ??
      config.stateDir ??
      join(rootDir, ".openhands-memory"),
  );
  // The packaged desktop app copies the companion under `agent-memory/`,
  // while the source checkout keeps it under `packages/agent-memory/`.
  const packagedEntry = join(rootDir, "agent-memory", "src", "main.mjs");
  const workspaceEntry = join(
    rootDir,
    "packages",
    "agent-memory",
    "src",
    "main.mjs",
  );
  const entryPath =
    env.OH_MEMORY_ENTRY ??
    config.entryPath ??
    (existsSync(packagedEntry)
      ? packagedEntry
      : existsSync(workspaceEntry)
        ? workspaceEntry
        : null);
  if (enabled && (!entryPath || !isAbsolute(entryPath)))
    throw new Error("Enabled memory service requires an absolute entryPath");
  return {
    enabled,
    entryPath: enabled ? entryPath : null,
    host,
    port: number(env.OH_MEMORY_PORT ?? config.port, DEFAULT_PORT),
    stateDir,
    ...(config.agentServerUrl ? { agentServerUrl: config.agentServerUrl } : {}),
    ...(config.agentServerKey ? { agentServerKey: config.agentServerKey } : {}),
    ...(config.agentServerTimeZone
      ? { agentServerTimeZone: config.agentServerTimeZone }
      : {}),
    ...(config.approvedRoots
      ? { approvedRoots: [...config.approvedRoots] }
      : {}),
    ...(config.captureAllWorkspaces ? { captureAllWorkspaces: true } : {}),
    ...(config.allowedOrigins
      ? { allowedOrigins: [...config.allowedOrigins] }
      : {}),
  };
}

export async function startManagedMemory(
  config,
  { spawnService, pairService = pairManagedMemory, registerShutdownHook },
) {
  const launch = resolveMemoryLaunch(config, config.env ?? process.env);
  if (!launch.enabled) return { ready: false, url: null };
  let service;
  try {
    let readyResolve;
    const ready = new Promise((resolveReady) => {
      readyResolve = resolveReady;
    });
    service = await spawnService({
      ...launch,
      onReady: (value) => readyResolve(value),
    });
    const endpoint = await Promise.race([
      ready,
      new Promise((resolveReady) =>
        setTimeout(() => resolveReady(null), 15000),
      ),
    ]);
    if (!endpoint?.url) {
      await service?.stop?.();
      return { ready: false, url: null };
    }
    const adminToken = endpoint.pairCodePath
      ? await pairService({
          url: endpoint.url,
          pairCodePath: endpoint.pairCodePath,
        })
      : null;
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      await service.stop();
    };
    registerShutdownHook(stop);
    return {
      ready: true,
      url: endpoint.url,
      adminToken,
      readerCredentialFile: endpoint.readerCredentialFile ?? null,
    };
  } catch {
    await service?.stop?.().catch(() => undefined);
    return { ready: false, url: null };
  }
}
