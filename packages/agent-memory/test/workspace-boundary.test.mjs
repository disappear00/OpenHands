import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import packageInfo from "../package.json" with { type: "json" };

test("workspace package exposes the typed client without sibling-source imports", async () => {
  assert.equal(packageInfo.name, "@openhands/agent-memory");
  assert.equal(packageInfo.exports["."].import, "./src/client.mjs");
  const client = await import("../src/client.mjs");
  assert.equal(typeof client.createMemoryClient, "function");
  const source = await readFile(
    fileURLToPath(new URL("../src/client.mjs", import.meta.url)),
    "utf8",
  );
  assert.equal(source.includes("OpenHandsMemory"), false);
});

test("discovery and credential files remain separate from the package exports", async () => {
  const source = await readFile(
    fileURLToPath(new URL("../src/mcp/main.mjs", import.meta.url)),
    "utf8",
  );
  assert.equal(source.includes("process.argv"), true);
  assert.equal(source.includes("credentialFile"), true);
  assert.equal(source.includes("token ="), false);
});
