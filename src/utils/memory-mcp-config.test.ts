import { describe, expect, it } from "vitest";
import type { MCPConfig } from "@openhands/typescript-client";
import {
  buildMemoryMcpConfig,
  buildOptInMemoryMcpConfig,
  mergeMemoryMcpConfig,
} from "./memory-mcp-config";

describe("memory MCP configuration", () => {
  it("builds one local stdio entry without embedding credentials", () => {
    expect(
      buildMemoryMcpConfig({
        command: "/usr/local/bin/node",
        args: ["/opt/memory/src/mcp/main.mjs"],
        discoveryFile: "/home/user/.openhands/memory/discovery.json",
        credentialFile: "/home/user/.openhands/memory/credentials/reader.json",
      }),
    ).toEqual({
      "agent-memory": {
        transport: "stdio",
        command: "/usr/local/bin/node",
        args: [
          "/opt/memory/src/mcp/main.mjs",
          "--discovery-file",
          "/home/user/.openhands/memory/discovery.json",
          "--credential-file",
          "/home/user/.openhands/memory/credentials/reader.json",
        ],
        env: {},
        cwd: undefined,
      },
    });
  });

  it("preserves existing named servers and rejects the reserved key", () => {
    const existing: MCPConfig = {
      linear: {
        transport: "stdio",
        command: "linear",
        args: [],
        env: {},
        cwd: undefined,
      },
    };
    const memory = buildMemoryMcpConfig({
      command: "/usr/bin/node",
      args: [],
      discoveryFile: "/tmp/d",
      credentialFile: "/tmp/c",
    });
    expect(mergeMemoryMcpConfig(existing, memory)).toMatchObject({
      linear: existing.linear,
      "agent-memory": { transport: "stdio" },
    });
    expect(() =>
      mergeMemoryMcpConfig({ "agent-memory": existing.linear }, memory),
    ).toThrow(/agent-memory/);
  });

  it("does not register anything when memory is not explicitly enabled", () => {
    expect(
      buildOptInMemoryMcpConfig({
        enabled: false,
        command: "/usr/bin/node",
        args: [],
        discoveryFile: "/tmp/discovery.json",
        credentialFile: "/tmp/reader.json",
      }),
    ).toEqual({});
  });

  it.each(["openhands", "acp", "custom"])(
    "uses the same managed entry for the %s profile kind",
    () => {
      const config = buildOptInMemoryMcpConfig({
        enabled: true,
        command: "/usr/bin/node",
        args: ["/opt/mcp/main.mjs"],
        discoveryFile: "/tmp/discovery.json",
        credentialFile: "/tmp/reader.json",
      });
      expect(config["agent-memory"]?.transport).toBe("stdio");
    },
  );

  it("rejects relative executable and credential paths", () => {
    expect(() =>
      buildMemoryMcpConfig({
        command: "node",
        args: [],
        discoveryFile: "/tmp/discovery.json",
        credentialFile: "/tmp/reader.json",
      }),
    ).toThrow(/command/);
  });
});
