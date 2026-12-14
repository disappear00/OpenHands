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
import { validEventTimeZone } from "./connectors/event-time.mjs";
import {
  ConversationClient,
  AgentProfilesClient,
  ProfilesClient,
  ServerClient,
} from "@openhands/typescript-client/clients";
import { createMichoModelAnalyzer } from "./emotional/model-analyzer.mjs";
import { createMichoPersonalityWorker } from "./emotional/personality-worker.mjs";
import { createMichoCardChat } from "./emotional/card-chat.mjs";
import { authorizeConversation } from "./search.mjs";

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
    else if (flag === "--capture-all-workspaces")
      result.captureAllWorkspaces = true;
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
  captureAllWorkspaces,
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
    ...(captureAllWorkspaces ? { captureAllWorkspaces: true } : {}),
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
  let emotionRun;
  const emotionAbort = new AbortController();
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
    let emotionWorker = createEmotionWorker({
      store,
      processTurn: async () => ({
        status: "ignored",
        reason: "model_unavailable",
      }),
    });
    let personality;
    let cardChat;
    store.getMichoIdentity();
    const scheduleEmotionWork = () => {
      if (emotionStopped) return;
      emotionTimer = setTimeout(async () => {
        try {
          emotionRun = (async () => {
            // Independent durable jobs must survive one another's failures.
            // Keep serial execution and shutdown draining, but never let a
            // failed assessment starve a previously authorized pending action.
            for (const [stage, work] of [
              ["message_change", () => emotionWorker.processOne()],
              ["pending_action", () => personality?.processDue()],
            ]) {
              if (emotionStopped) break;
              try {
                await work();
              } catch (error) {
                console.error(
                  JSON.stringify({
                    type: "micho-model-error",
                    stage,
                    code:
                      error instanceof MemoryError ? error.code : "UNAVAILABLE",
                    status: Number.isInteger(error?.status)
                      ? error.status
                      : null,
                  }),
                );
              }
            }
          })();
          await emotionRun;
        } catch {
          /* leases make failures retryable */
        }
        scheduleEmotionWork();
      }, 5000);
    };
    scheduleEmotionWork();
    if (config.agentServerUrl && config.agentServerKey) {
      const launchSource = buildCollectorSource({
        id: config.sourceId,
        agentServerUrl: config.agentServerUrl,
        allowedProjects: config.allowedProjects,
        allowPersonal: config.allowPersonal,
        approvedRoots: config.approvedRoots,
        captureAllWorkspaces: config.captureAllWorkspaces,
        eventTimeZone: config.eventTimeZone,
      });
      const previousSource = store.getSource(launchSource.id);
      const source =
        previousSource?.connectionId === launchSource.connectionId
          ? { ...launchSource, ...previousSource }
          : launchSource;
      store.setSource(source);
      readerCredential = auth.issueManagedReader(source.id);
      const accessProvider = () => auth.authenticate(readerCredential.token);
      const model = createMichoModelAnalyzer({
        store,
        onFailure: (failure) =>
          console.error(
            JSON.stringify({ type: "micho-model-error", ...failure }),
          ),
        authorizeInput: (input) => {
          const settings = store.getCompanionSettings();
          if (!settings?.analysisEnabled) throw new MemoryError("FORBIDDEN");
          const user = input.user ?? input.message;
          authorizeConversation(
            store,
            accessProvider(),
            user.sourceId,
            user.sessionId,
          );
          if (!store.getMessage(user)) throw new MemoryError("CONFLICT");
        },
        client: new ConversationClient({
          host: config.agentServerUrl,
          apiKey: config.agentServerKey,
          timeout: 30000,
        }),
        profiles: new AgentProfilesClient({
          host: config.agentServerUrl,
          apiKey: config.agentServerKey,
          timeout: 10000,
        }),
        llmProfiles: new ProfilesClient({
          host: config.agentServerUrl,
          apiKey: config.agentServerKey,
          timeout: 10000,
        }),
        signal: emotionAbort.signal,
      });
      personality = createMichoPersonalityWorker({
        store,
        analyze: model.analyze,
        accessProvider,
        onFailure: (failure) =>
          console.error(
            JSON.stringify({ type: "micho-model-error", ...failure }),
          ),
      });
      cardChat = createMichoCardChat({
        store,
        accessProvider,
        client: new ConversationClient({
          host: config.agentServerUrl,
          apiKey: config.agentServerKey,
          timeout: 30000,
        }),
        server: new ServerClient({
          host: config.agentServerUrl,
          apiKey: config.agentServerKey,
          timeout: 10000,
        }),
        signal: emotionAbort.signal,
      });
      emotionWorker = createEmotionWorker({
        store,
        leaseMs: 180000,
        processTurn: personality.processTurn,
      });
      const agentClient = createAgentServerClient({
        host: config.agentServerUrl,
        apiKey: config.agentServerKey,
      });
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
      collectorStatuses: () => collector?.statuses() ?? [],
      openMichoCardChat: (id, identity) =>
        cardChat
          ? cardChat.open(id, identity)
          : Promise.reject(new MemoryError("UNAVAILABLE")),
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
      emotionAbort.abort();
      await emotionRun?.catch(() => {});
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
        emotionAbort.abort();
        await emotionRun?.catch(() => {});
        await collector?.stop();
        await api.close();
        store.close();
      },
    };
  } catch (error) {
    emotionStopped = true;
    clearTimeout(emotionTimer);
    emotionAbort.abort();
    await emotionRun?.catch(() => {});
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
