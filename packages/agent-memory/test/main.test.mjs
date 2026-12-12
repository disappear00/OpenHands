import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { memoryFixture, sampleSource } from "./helpers.mjs";
import { buildCollectorSource } from "../src/main.mjs";

const entry = fileURLToPath(new URL("../src/main.mjs", import.meta.url));
const run = promisify(execFile);

async function start(f, extraArgs = []) {
  const stateDir = join(f.directory, "cli-state");
  const child = spawn(
    process.execPath,
    [entry, "--state-dir", stateDir, "--port", "0", ...extraArgs],
    { stdio: ["ignore", "pipe", "pipe", "ipc"] },
  );
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const exited = once(child, "exit");
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (child.connected) child.disconnect();
    else child.kill("SIGTERM");
    await exited;
  };
  f.cleanup(stop);
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("Companion readiness timed out"));
    }, 10000);
    child.once("message", (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Companion exited before ready (${code}): ${output}`));
    });
  });
  assert.equal(ready.type, "ready");
  return { ready, stateDir, stop, exited, output: () => output };
}

test("CLI service exits on parent IPC disconnect without leaving its listener alive", async (t) => {
  const f = await memoryFixture(t);
  const child = await start(f);
  const response = await fetch(
    `${child.ready.url}/api/agent-memory/v1/healthz`,
  );
  assert.equal(response.status, 200);
  const code = (await readFile(child.ready.pairCodePath, "utf8")).trim();
  assert.equal(child.output().includes(code), false);
  await child.stop();
  assert.equal((await child.exited)[0], 0);
  await assert.rejects(fetch(`${child.ready.url}/api/agent-memory/v1/healthz`));
});

test("managed collector restart preserves explicitly paused source and selected session grants", async (t) => {
  const f = await memoryFixture(t);
  const args = [
    "--agent-server-url",
    "http://127.0.0.1:29999",
    "--agent-server-key",
    "synthetic",
    "--agent-root",
    "/approved",
  ];
  const first = await start(f, args);
  const code = (await readFile(first.ready.pairCodePath, "utf8")).trim();
  const paired = await (
    await fetch(`${first.ready.url}/api/agent-memory/v1/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    })
  ).json();
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${paired.token}`,
  };
  const saved = await fetch(
    `${first.ready.url}/api/agent-memory/v1/sources/local-agent-server`,
    {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        enabled: false,
        approvedSessions: { mode: "selected", sessionIds: ["keep"] },
      }),
    },
  );
  assert.equal(saved.status, 200);
  await first.stop();
  const second = await start(f, args);
  const sources = await (
    await fetch(`${second.ready.url}/api/agent-memory/v1/sources`, { headers })
  ).json();
  assert.equal(sources[0].config.enabled, false);
  assert.deepEqual(sources[0].config.approvedSessions, {
    mode: "selected",
    sessionIds: ["keep"],
  });
});

test("CLI refuses to adopt a nonempty unowned state directory", async (t) => {
  const f = await memoryFixture(t);
  const sentinel = join(f.directory, "unrelated.txt");
  await writeFile(sentinel, "user-owned sentinel");
  await assert.rejects(
    run(process.execPath, [entry, "--state-dir", f.directory, "--port", "0"], {
      timeout: 10000,
    }),
    (error) =>
      error.code === 1 &&
      JSON.parse(error.stderr.trim().split(/\r?\n/).at(-1)).code ===
        "VALIDATION",
  );
  assert.equal(await readFile(sentinel, "utf8"), "user-owned sentinel");
  assert.equal(existsSync(join(f.directory, ".memory-state.json")), false);
});

test("explicit auth reset requires stopped service, revokes old tokens and preserves stored sources", async (t) => {
  const f = await memoryFixture(t);
  const first = await start(f);
  const code = (await readFile(first.ready.pairCodePath, "utf8")).trim();
  const paired = await (
    await fetch(`${first.ready.url}/api/agent-memory/v1/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    })
  ).json();
  assert.ok(paired.token);
  const added = await fetch(`${first.ready.url}/api/agent-memory/v1/sources`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${paired.token}`,
    },
    body: JSON.stringify(sampleSource()),
  });
  assert.equal(added.status, 200);
  await added.arrayBuffer();
  await assert.rejects(
    run(
      process.execPath,
      [entry, "--state-dir", first.stateDir, "--reset-auth"],
      { timeout: 10000 },
    ),
    (error) => error.code === 1,
  );
  const stillAuthorized = await fetch(
    `${first.ready.url}/api/agent-memory/v1/sources`,
    { headers: { authorization: `Bearer ${paired.token}` } },
  );
  assert.equal(stillAuthorized.status, 200);
  await stillAuthorized.arrayBuffer();
  await first.stop();
  await run(
    process.execPath,
    [entry, "--state-dir", first.stateDir, "--reset-auth"],
    { timeout: 10000 },
  );
  const second = await start(f);
  const denied = await fetch(
    `${second.ready.url}/api/agent-memory/v1/sources`,
    { headers: { authorization: `Bearer ${paired.token}` } },
  );
  assert.equal(denied.status, 401);
  await denied.arrayBuffer();
  const newCode = (await readFile(second.ready.pairCodePath, "utf8")).trim();
  const fresh = await (
    await fetch(`${second.ready.url}/api/agent-memory/v1/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: newCode }),
    })
  ).json();
  const sources = await (
    await fetch(`${second.ready.url}/api/agent-memory/v1/sources`, {
      headers: { authorization: `Bearer ${fresh.token}` },
    })
  ).json();
  assert.equal(sources[0].config.id, "source-a");
});

test("ordinary restart does not recreate pairing after the admin code was consumed", async (t) => {
  const f = await memoryFixture(t);
  const first = await start(f);
  const code = (await readFile(first.ready.pairCodePath, "utf8")).trim();
  const paired = await fetch(`${first.ready.url}/api/agent-memory/v1/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  assert.equal(paired.status, 200);
  await paired.arrayBuffer();
  await first.stop();
  const second = await start(f);
  assert.equal(existsSync(second.ready.pairCodePath), false);
});

test("collector source is generic, explicitly scoped, and independent of Agent brand", () => {
  const source = buildCollectorSource({
    id: "local-agent-server",
    agentServerUrl: "http://127.0.0.1:18000",
    allowedProjects: ["project-a"],
    allowPersonal: false,
    approvedRoots: ["C:/workspace"],
  });
  assert.deepEqual(source, {
    id: "local-agent-server",
    agentIdentity: {
      id: "agent-server",
      name: "OpenHands Agent Server",
      version: null,
      protocolVersion: 1,
    },
    connectionId: "http://127.0.0.1:18000",
    kind: "agent_server",
    enabled: true,
    approvedSessions: { mode: "all" },
    allowedProjects: ["project-a"],
    allowPersonal: false,
    approvedRoots: ["C:/workspace"],
  });
});

test("collector records a provided event timezone but never assumes one for an unknown server", () => {
  const config = { agentServerUrl: "http://127.0.0.1:18000" };
  assert.equal(buildCollectorSource(config).eventTimeZone, undefined);
  assert.equal(
    buildCollectorSource({ ...config, eventTimeZone: "Asia/Shanghai" })
      .eventTimeZone,
    "Asia/Shanghai",
  );
  assert.throws(
    () => buildCollectorSource({ ...config, eventTimeZone: "not-a-time-zone" }),
    { code: "VALIDATION" },
  );
});
