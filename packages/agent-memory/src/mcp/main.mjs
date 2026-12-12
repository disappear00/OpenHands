import { readFile, lstat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMemoryClient, MemoryError } from "../client.mjs";
import { createMemoryMcpServer } from "./server.mjs";
import { assertPrivateFile } from "../permissions.mjs";

async function readJson(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 65536)
    throw new MemoryError("VALIDATION");
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path)),
  );
}

/** Connects to an existing companion only; never owns storage or starts a service. */
export async function runMemoryMcpStdio({ discoveryFile, credentialFile }) {
  assertPrivateFile(credentialFile);
  const discovery = await readJson(discoveryFile);
  const credentials = await readJson(credentialFile);
  if (credentials.role !== "reader") throw new MemoryError("FORBIDDEN");
  if (discovery.protocolVersion !== 1)
    throw new MemoryError("UNSUPPORTED_SOURCE");
  const client = createMemoryClient({
    baseUrl: discovery.url,
    token: credentials.token,
    timeoutMs: 2000,
  });
  const server = createMemoryMcpServer({ client });
  await server.connect(new StdioServerTransport());
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await server.close();
  };
  process.stdin.once("end", close);
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, close);
  return server;
}

let direct = false;
try {
  direct =
    process.argv[1] &&
    realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url));
} catch {
  /* Imported entry. */
}
if (direct) {
  const args = process.argv.slice(2);
  if (
    args.length !== 4 ||
    args[0] !== "--discovery-file" ||
    args[2] !== "--credential-file"
  ) {
    console.error("memory-mcp:VALIDATION");
    process.exitCode = 1;
  } else
    runMemoryMcpStdio({
      discoveryFile: args[1],
      credentialFile: args[3],
    }).catch((error) => {
      console.error(
        `memory-mcp:${error instanceof MemoryError ? error.code : "UNAVAILABLE"}`,
      );
      process.exitCode = 1;
    });
}
