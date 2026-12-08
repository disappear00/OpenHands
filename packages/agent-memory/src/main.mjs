import { existsSync, readFileSync, writeFileSync, readdirSync, realpathSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openMemoryStore } from "./store.mjs";
import { createMemoryAuth } from "./auth.mjs";
import { startMemoryServer } from "./server.mjs";
import { ensurePrivateDirectory } from "./permissions.mjs";
import { MemoryError } from "./client.mjs";

function options(argv) {
  const result = { port: 0, allowedOrigins: [], reset: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--reset-auth") result.reset = true;
    else if (flag === "--state-dir") result.stateDir = argv[++i];
    else if (flag === "--port") result.port = Number(argv[++i]);
    else if (flag === "--allowed-origin") result.allowedOrigins.push(argv[++i]);
    else throw new MemoryError("VALIDATION");
  }
  if (typeof result.stateDir !== "string" || !result.stateDir || !Number.isInteger(result.port) || result.port < 0 || result.port > 65535) throw new MemoryError("VALIDATION");
  result.stateDir = resolve(result.stateDir);
  result.allowedOrigins = result.allowedOrigins.map((origin) => {
    try {
      const url = new URL(origin);
      if (!["http:", "https:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error();
      return url.origin;
    } catch { throw new MemoryError("VALIDATION"); }
  });
  return result;
}

function ownedDirectory(directory) {
  const marker = join(directory, ".memory-state.json");
  if (existsSync(directory) && !existsSync(marker) && readdirSync(directory).length) throw new MemoryError("VALIDATION");
  if (existsSync(marker)) {
    try {
      if (JSON.parse(readFileSync(marker, "utf8")).owner !== "agent-memory-companion") throw new Error();
    } catch { throw new MemoryError("VALIDATION"); }
  }
  ensurePrivateDirectory(directory);
  if (!existsSync(marker)) writeFileSync(marker, JSON.stringify({ owner: "agent-memory-companion", version: 1 }), { flag: "wx", mode: 0o600 });
}

/** Started only by an explicit command/launcher; never by a client or MCP bridge. */
export async function main(argv = process.argv.slice(2)) {
  const config = options(argv);
  ownedDirectory(config.stateDir);
  const store = openMemoryStore({ databasePath: join(config.stateDir, "memory.sqlite") });
  try {
    // Acquire the store instance lease before touching authentication state.
    const auth = createMemoryAuth({ credentialDir: join(config.stateDir, "credentials") });
    if (config.reset) {
      auth.resetAuth();
      store.close();
      console.log(JSON.stringify({ type: "auth-reset", pairCodePath: auth.pairCodePath }));
      return;
    }
    const api = await startMemoryServer({ store, auth, host: "127.0.0.1", port: config.port, allowedOrigins: config.allowedOrigins });
    const ready = { type: "ready", url: api.url, protocolVersion: 1, pairCodePath: auth.pairCodePath };
    writeFileSync(join(config.stateDir, "discovery.json"), JSON.stringify({ url: api.url, protocolVersion: 1 }), { mode: 0o600 });
    console.log(JSON.stringify(ready));
    if (process.send) process.send(ready);
    let stopping = false;
    const shutdown = async () => {
      if (stopping) return;
      stopping = true;
      await api.close();
      store.close();
      process.exit(0);
    };
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, shutdown);
    if (process.channel) process.on("disconnect", shutdown);
    return { ...api, close: async () => { await api.close(); store.close(); } };
  } catch (error) {
    store.close();
    throw error;
  }
}

let direct = false;
try { direct = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { /* Imported module. */ }
if (direct) {
  main().catch((error) => {
    console.error(JSON.stringify({ type: "error", code: error instanceof MemoryError ? error.code : "UNAVAILABLE" }));
    process.exitCode = 1;
  });
}
