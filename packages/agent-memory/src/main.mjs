import {
  existsSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openMemoryStore } from "./store.mjs";
import { createMemoryAuth } from "./auth.mjs";
import { startMemoryServer } from "./server.mjs";
import { ensurePrivateDirectory } from "./permissions.mjs";
import { MemoryError } from "./client.mjs";
import {
  createAgentServerClient,
  syncAgentServer,
} from "./connectors/agent-server.mjs";
import { startCollectors } from "./connectors/scheduler.mjs";
import { createEmotionWorker } from "./emotional/companion.mjs";
import { createCareDispatcher } from "./emotional/dispatcher.mjs";
import { validEventTimeZone } from "./connectors/event-time.mjs";

function options(argv) {
  const result = { port: 0, allowedOrigins: [], reset: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--reset-auth") result.reset = true;
    else if (flag === "--state-dir") result.stateDir = argv[++i];
    else if (flag === "--port") result.port = Number(argv[++i]);
    else if (flag === "--allowed-origin") result.allowedOrigins.push(argv[++i]);
    else if (flag === "--agent-server-url") result.agentServerUrl = argv[++i];
    else if (flag === "--agent-server-key") result.agentServerKey = argv[++i];
    else if (flag === "--agent-server-time-zone")
      result.eventTimeZone = argv[++i];
    else if (flag === "--source-id") result.sourceId = argv[++i];
    else if (flag === "--agent-root")
      (result.approvedRoots ??= []).push(argv[++i]);
    else if (flag === "--allowed-project")
      (result.allowedProjects ??= []).push(argv[++i]);
    else if (flag === "--allow-personal") result.allowPersonal = true;
    else throw new MemoryError("VALIDATION");
  }
  if (
    typeof result.stateDir !== "string" ||
    !result.stateDir ||
    !Number.isInteger(result.port) ||
    result.port < 0 ||
    result.port > 65535
  )
    throw new MemoryError("VALIDATION");
  result.stateDir = resolve(result.stateDir);
  result.allowedOrigins = result.allowedOrigins.map((origin) => {
    try {
      const url = new URL(origin);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      )
        throw new Error();
      return url.origin;
    } catch {
      throw new MemoryError("VALIDATION");
    }
  });
  return result;
}

function ownedDirectory(directory) {
  const marker = join(directory, ".memory-state.json");
  if (
    existsSync(directory) &&
    !existsSync(marker) &&
    readdirSync(directory).length
  )
    throw new MemoryError("VALIDATION");
  if (existsSync(marker)) {
    try {
      if (
        JSON.parse(readFileSync(marker, "utf8")).owner !==
        "agent-memory-companion"
      )
        throw new Error();
    } catch {
      throw new MemoryError("VALIDATION");
    }
  }
  ensurePrivateDirectory(directory);
  if (!existsSync(marker))
    writeFileSync(
      marker,
      JSON.stringify({ owner: "agent-memory-companion", version: 1 }),
      { flag: "wx", mode: 0o600 },
    );
}

export function buildCollectorSource({
  id = "local-agent-server",
  agentServerUrl,
  allowedProjects = [],
  allowPersonal = false,
  approvedRoots = [],
  eventTimeZone,
}) {
  if (typeof agentServerUrl !== "string" || !agentServerUrl)
    throw new MemoryError("VALIDATION");
  if (eventTimeZone !== undefined && !validEventTimeZone(eventTimeZone))
    throw new MemoryError("VALIDATION");
  return {
    id,
    agentIdentity: {
      id: "agent-server",
      name: "OpenHands Agent Server",
      version: null,
      protocolVersion: 1,
    },
    connectionId: agentServerUrl,
    kind: "agent_server",
    enabled: true,
    approvedSessions: { mode: "all" },
    allowedProjects: [...allowedProjects],
    allowPersonal,
    approvedRoots: [...approvedRoots],
    ...(eventTimeZone ? { eventTimeZone } : {}),
  };
}

/** Started only by an explicit command/launcher; never by a client or MCP bridge. */
export async function main(argv = process.argv.slice(2)) {
  const config = options(argv);
  ownedDirectory(config.stateDir);
  const store = openMemoryStore({
    databasePath: join(config.stateDir, "memory.sqlite"),
  });
  let readerCredential;
  let emotionTimer;
  let emotionStopped = false;
  try {
    // Acquire the store instance lease before touching authentication state.
    const auth = createMemoryAuth({
      credentialDir: join(config.stateDir, "credentials"),
    });
    if (config.reset) {
      auth.resetAuth();
      store.close();
      console.log(
        JSON.stringify({ type: "auth-reset", pairCodePath: auth.pairCodePath }),
      );
      return;
    }
    let collector;
    const emotionWorker = createEmotionWorker({ store });
    let careDispatcher;
    const scheduleEmotionWork = () => {
      if (emotionStopped) return;
      emotionTimer = setTimeout(async () => {
        try {
          await emotionWorker.processOne();
          await careDispatcher?.processOne();
        } catch {
          /* leases make failures retryable */
        }
        scheduleEmotionWork();
      }, 5000);
    };
    scheduleEmotionWork();
    if (config.agentServerUrl && config.agentServerKey) {
      const source = buildCollectorSource({
        id: config.sourceId,
        agentServerUrl: config.agentServerUrl,
        allowedProjects: config.allowedProjects,
        allowPersonal: config.allowPersonal,
        approvedRoots: config.approvedRoots,
        eventTimeZone: config.eventTimeZone,
      });
      store.setSource(source);
      readerCredential = auth.issueManagedReader(source.id);
      const agentClient = createAgentServerClient({
        host: config.agentServerUrl,
        apiKey: config.agentServerKey,
      });
      careDispatcher = createCareDispatcher({ store, client: agentClient });
      collector = startCollectors({
        sources: [source],
        store,
        connectors: {
          agent_server: (input) =>
            syncAgentServer({ ...input, source, client: agentClient }),
        },
        intervalMs: 5000,
        signal: new AbortController().signal,
      });
    }
    const api = await startMemoryServer({
      store,
      auth,
      host: "127.0.0.1",
      port: config.port,
      allowedOrigins: config.allowedOrigins,
    });
    const ready = {
      type: "ready",
      url: api.url,
      protocolVersion: 1,
      pairCodePath: auth.pairCodePath,
      readerCredentialFile: readerCredential?.credentialFile ?? null,
    };
    writeFileSync(
      join(config.stateDir, "discovery.json"),
      JSON.stringify({ url: api.url, protocolVersion: 1 }),
      { mode: 0o600 },
    );
    console.log(JSON.stringify(ready));
    if (process.send) process.send(ready);
    let stopping = false;
    const shutdown = async () => {
      if (stopping) return;
      stopping = true;
      await collector?.stop();
      emotionStopped = true;
      clearTimeout(emotionTimer);
      await api.close();
      store.close();
      process.exit(0);
    };
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
      process.on(signal, shutdown);
    if (process.channel) process.on("disconnect", shutdown);
    return {
      ...api,
      close: async () => {
        emotionStopped = true;
        clearTimeout(emotionTimer);
        await collector?.stop();
        await api.close();
        store.close();
      },
    };
  } catch (error) {
    emotionStopped = true;
    clearTimeout(emotionTimer);
    store.close();
    throw error;
  }
}

let direct = false;
try {
  direct =
    process.argv[1] &&
    realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url));
} catch {
  /* Imported module. */
}
if (direct) {
  main().catch((error) => {
    console.error(
      JSON.stringify({
        type: "error",
        code: error instanceof MemoryError ? error.code : "UNAVAILABLE",
      }),
    );
    process.exitCode = 1;
  });
}
