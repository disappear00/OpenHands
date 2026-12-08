import { describe, expect, it } from "vitest";
import { buildManagedMemoryMcpPatch } from "./settings-service.api";

describe("managed memory MCP settings owner", () => {
  it("returns an explicit named-server patch while preserving the existing catalog", () => {
    const patch = buildManagedMemoryMcpPatch(
      {
        linear: {
          transport: "stdio",
          command: "/usr/bin/linear",
          args: [],
          env: {},
          cwd: undefined,
        },
      },
      {
        enabled: true,
        command: "/usr/bin/node",
        args: ["/opt/memory/src/mcp/main.mjs"],
        discoveryFile: "/tmp/discovery.json",
        credentialFile: "/tmp/reader.json",
      },
    );
    expect(patch["agent-memory"]).toMatchObject({ transport: "stdio" });
    expect(patch.linear).toBeUndefined();
  });

  it("returns no patch when the user has not opted in", () => {
    expect(
      buildManagedMemoryMcpPatch(
        {},
        {
          enabled: false,
          command: "/usr/bin/node",
          args: [],
          discoveryFile: "/tmp/d",
          credentialFile: "/tmp/c",
        },
      ),
    ).toEqual({});
  });
});
