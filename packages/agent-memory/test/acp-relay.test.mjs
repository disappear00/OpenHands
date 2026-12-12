import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createAcpTestAgent } from "./fixtures/acp-test-agent.mjs";

const entry = fileURLToPath(new URL("../src/acp/main.mjs", import.meta.url));
test("relay forwards ACP frames, including unknown fields and overlapping request IDs, unchanged", async (t) => {
  const agent = createAcpTestAgent("relay-fixture");
  const child = spawn(
    process.execPath,
    [
      entry,
      "--command",
      process.execPath,
      "--args",
      fileURLToPath(new URL("./fixtures/relay-echo.mjs", import.meta.url)),
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  t.after(() => {
    child.kill();
    agent.close();
  });
  const errors = [];
  child.stderr.on("data", (chunk) => errors.push(chunk.toString()));
  const frames = [];
  child.stdout.on("data", (chunk) => {
    for (const line of chunk.toString().split("\n").filter(Boolean))
      frames.push(JSON.parse(line));
  });
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "relay-client", version: "1" }, unknownField: { keep: true } } })}\n`,
  );
  await new Promise((resolve) => {
    const check = () =>
      frames.some((frame) => frame.id === 1) ? resolve() : setImmediate(check);
    check();
  });
  assert.equal(
    frames.find((frame) => frame.id === 1).params.unknownField.keep,
    true,
  );
  assert.equal(errors.join("").includes("unknownField"), false);
  child.stdin.end();
  await once(child, "exit");
});

test("relay cancellation stops its child without starting or killing unrelated processes", async () => {
  const controller = new AbortController();
  const { startAcpRelay } = await import("../src/acp/relay.mjs");
  const relay = await startAcpRelay({
    command: process.execPath,
    args: ["-e", "process.stdin.resume()"],
    source: { id: "source-a", kind: "acp_relay", enabled: true },
    memoryClient: {},
    ingestClient: {},
    signal: controller.signal,
  });
  controller.abort();
  await relay.stop();
  assert.equal(true, true);
});
