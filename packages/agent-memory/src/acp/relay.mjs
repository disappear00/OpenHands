import { spawn } from "node:child_process";
import { createAcpCapture } from "./capture.mjs";

function parseArgs(args) {
  const commandIndex = args.indexOf("--command");
  const command = commandIndex >= 0 ? args[commandIndex + 1] : null;
  const argsIndex = args.indexOf("--args");
  const separator = args.indexOf("--");
  return {
    command,
    args:
      argsIndex >= 0
        ? [args[argsIndex + 1]]
        : separator >= 0
          ? args.slice(separator + 1)
          : [],
  };
}

/** Transparent stdio relay. It forwards bytes and observes valid ACP JSON frames asynchronously. */
export async function startAcpRelay({
  command,
  args = [],
  source,
  memoryClient,
  ingestClient,
  signal,
  sessionRegistry = {
    segment: (sessionId, kind) => ({
      id: `${kind}-${sessionId}`,
      captureEpochId: `${kind}-${sessionId}`,
      kind,
      archived: kind === "replay",
      startedAt: new Date().toISOString(),
    }),
  },
}) {
  if (typeof command !== "string" || !command || !source?.id || !source.enabled)
    throw new Error("Invalid ACP relay configuration");
  const child = spawn(command, args, {
    stdio: ["pipe", "pipe", "inherit", "ipc"],
    windowsHide: true,
  });
  const capture = ingestClient
    ? createAcpCapture({ sourceId: source.id, sessionRegistry, ingestClient })
    : null;
  let stopped = false;
  let input = "";
  let output = "";
  const observe = (direction, chunk) => {
    const text = chunk.toString("utf8");
    if (direction === "client_to_agent") input += text;
    else output += text;
    const buffer = direction === "client_to_agent" ? input : output;
    const lines = buffer.split(/\r?\n/);
    if (direction === "client_to_agent") input = lines.pop() ?? "";
    else output = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        capture?.observe(direction, JSON.parse(line));
      } catch {
        /* malformed frames are still forwarded */
      }
    }
  };
  process.stdin.on("data", (chunk) => {
    if (!stopped) {
      observe("client_to_agent", chunk);
      child.stdin.write(chunk);
    }
  });
  child.stdout.on("data", (chunk) => {
    if (!stopped) {
      observe("agent_to_client", chunk);
      process.stdout.write(chunk);
    }
  });
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.stdin.pause();
    child.stdin.destroy();
    if (!child.killed) child.kill();
    await new Promise((resolve) => child.once("exit", resolve));
    await capture?.flush().catch(() => undefined);
    capture?.close();
  };
  signal?.addEventListener("abort", stop, { once: true });
  child.once("exit", () => {
    if (!stopped) void stop();
  });
  return { stop };
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  return startAcpRelay({
    command: options.command,
    args: options.args,
    source: { id: "relay-source", enabled: true },
    memoryClient: {},
    signal: undefined,
  });
}
