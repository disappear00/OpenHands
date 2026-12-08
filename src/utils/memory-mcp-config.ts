import type { MCPConfig } from "@openhands/typescript-client";

const MEMORY_SERVER_NAME = "agent-memory";

export interface MemoryMcpConfigInput {
  command: string;
  args: string[];
  discoveryFile: string;
  credentialFile: string;
}

export interface ManagedMemoryMcpOptions extends MemoryMcpConfigInput {
  enabled: boolean;
}

function requiredPath(value: string, field: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    /[\r\n]/.test(value) ||
    !/^(?:[A-Za-z]:[\\/]|\/)/.test(value)
  ) {
    throw new Error(`Invalid memory MCP ${field}`);
  }
  return value;
}

/** Creates the only MCP entry used for the local memory companion. */
export function buildMemoryMcpConfig(input: MemoryMcpConfigInput): MCPConfig {
  const command = requiredPath(input.command, "command");
  const discoveryFile = requiredPath(input.discoveryFile, "discoveryFile");
  const credentialFile = requiredPath(input.credentialFile, "credentialFile");
  if (
    !Array.isArray(input.args) ||
    input.args.some((arg) => typeof arg !== "string" || /[\r\n]/.test(arg))
  ) {
    throw new Error("Invalid memory MCP args");
  }
  return {
    [MEMORY_SERVER_NAME]: {
      transport: "stdio",
      command,
      args: [
        ...input.args,
        "--discovery-file",
        discoveryFile,
        "--credential-file",
        credentialFile,
      ],
      env: {},
      cwd: undefined,
    },
  };
}

/** Explicit opt-in boundary: disabled memory never mutates a profile/catalog. */
export function buildOptInMemoryMcpConfig(
  input: ManagedMemoryMcpOptions,
): MCPConfig {
  return input.enabled ? buildMemoryMcpConfig(input) : {};
}

/** Merges named MCP configuration without allowing the managed key to be overwritten. */
export function mergeMemoryMcpConfig(
  existing: MCPConfig,
  memory: MCPConfig,
): MCPConfig {
  if (Object.hasOwn(existing, MEMORY_SERVER_NAME)) {
    throw new Error(
      `MCP server name ${MEMORY_SERVER_NAME} is reserved for managed memory`,
    );
  }
  if (!Object.hasOwn(memory, MEMORY_SERVER_NAME)) {
    throw new Error(`MCP config must contain ${MEMORY_SERVER_NAME}`);
  }
  return { ...existing, ...memory };
}
