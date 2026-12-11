import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BashOutput } from "@openhands/typescript-client";
import AcpService from "#/api/acp-service/acp-service.api";

// Capture the command the service runs and control the BashOutput it sees.
const executeCommand = vi.hoisted(() => vi.fn());
const discoverModels = vi.hoisted(() => vi.fn());
vi.mock("@openhands/typescript-client/clients", () => ({
  BashClient: class {
    executeCommand = executeCommand;
  },
  ACPClient: class {
    discoverModels = discoverModels;
  },
}));
vi.mock("#/api/agent-server-client-options", () => ({
  getAgentServerClientOptions: () => ({
    host: "http://localhost",
    workingDir: "/",
  }),
}));

function bashOutput(partial: Partial<BashOutput>): BashOutput {
  return {
    id: "1",
    timestamp: "2026-01-01T00:00:00Z",
    command_id: "c1",
    order: 0,
    exit_code: 0,
    stdout: null,
    stderr: null,
    kind: "BashOutput",
    ...partial,
  } as BashOutput;
}

beforeEach(() => vi.clearAllMocks());

describe("AcpService.getAuthStatus", () => {
  describe("claude-code (claude auth status --json)", () => {
    it("runs the right command and maps loggedIn:true → authenticated", async () => {
      executeCommand.mockResolvedValue(
        bashOutput({
          stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }),
        }),
      );
      await expect(AcpService.getAuthStatus("claude-code")).resolves.toBe(
        "authenticated",
      );
      expect(executeCommand).toHaveBeenCalledWith(
        "claude auth status --json",
        undefined,
        expect.any(Number),
      );
    });

    it("maps loggedIn:false (even with a non-zero exit) → unauthenticated", async () => {
      executeCommand.mockResolvedValue(
        bashOutput({
          stdout: JSON.stringify({ loggedIn: false }),
          exit_code: 1,
        }),
      );
      await expect(AcpService.getAuthStatus("claude-code")).resolves.toBe(
        "unauthenticated",
      );
    });

    it("→ unknown when the CLI is missing (exit 127, no JSON on stdout)", async () => {
      // The "no available ACP process / CLI not installed" path.
      executeCommand.mockResolvedValue(
        bashOutput({
          exit_code: 127,
          stderr: "env: claude: No such file or directory",
        }),
      );
      await expect(AcpService.getAuthStatus("claude-code")).resolves.toBe(
        "unknown",
      );
    });
  });

  describe("codex (codex login status)", () => {
    it("→ authenticated even though the CLI writes to stderr", async () => {
      executeCommand.mockResolvedValue(
        bashOutput({ stderr: "Logged in using ChatGPT\n" }),
      );
      await expect(AcpService.getAuthStatus("codex")).resolves.toBe(
        "authenticated",
      );
    });

    it("→ unauthenticated on 'Not logged in'", async () => {
      executeCommand.mockResolvedValue(
        bashOutput({ stderr: "Not logged in\n" }),
      );
      await expect(AcpService.getAuthStatus("codex")).resolves.toBe(
        "unauthenticated",
      );
    });

    it("→ unknown when the CLI is missing", async () => {
      executeCommand.mockResolvedValue(
        bashOutput({ exit_code: 127, stderr: "codex: command not found" }),
      );
      await expect(AcpService.getAuthStatus("codex")).resolves.toBe("unknown");
    });
  });

  describe("gemini-cli (credentials file check)", () => {
    it("→ authenticated when the creds file is present", async () => {
      executeCommand.mockResolvedValue(bashOutput({ stdout: "present\n" }));
      await expect(AcpService.getAuthStatus("gemini-cli")).resolves.toBe(
        "authenticated",
      );
      // Probes the OAuth creds file, not a (nonexistent) gemini status command.
      expect(executeCommand.mock.calls[0][0]).toContain("oauth_creds.json");
    });

    it("→ unauthenticated when the creds file is absent", async () => {
      executeCommand.mockResolvedValue(bashOutput({ stdout: "absent\n" }));
      await expect(AcpService.getAuthStatus("gemini-cli")).resolves.toBe(
        "unauthenticated",
      );
    });
  });

  describe("pi (auth.json entry or registry api key)", () => {
    it("→ authenticated when a credential is present", async () => {
      executeCommand.mockResolvedValue(bashOutput({ stdout: "present\n" }));
      await expect(AcpService.getAuthStatus("pi")).resolves.toBe(
        "authenticated",
      );
    });

    it("reports pi's seeded empty auth.json as absent", async () => {
      if (process.platform === "win32") return;
      executeCommand.mockResolvedValue(bashOutput({ stdout: "absent\n" }));
      await AcpService.getAuthStatus("pi");
      const command = executeCommand.mock.calls[0][0] as string;
      const agentDir = mkdtempSync(join(tmpdir(), "pi-probe-"));
      const probe = (env: Record<string, string> = {}) =>
        execFileSync("sh", ["-c", command], {
          env: {
            PATH: process.env.PATH,
            PI_CODING_AGENT_DIR: agentDir,
            ...env,
          },
        })
          .toString()
          .trim();

      expect(probe()).toBe("absent");
      writeFileSync(join(agentDir, "auth.json"), "{}");
      expect(probe()).toBe("absent");
      expect(probe({ ANTHROPIC_API_KEY: "sk-ant-test" })).toBe("present");
      writeFileSync(
        join(agentDir, "auth.json"),
        JSON.stringify({ anthropic: { type: "api_key", key: "k" } }),
      );
      expect(probe()).toBe("present");
    });

    it("→ unauthenticated when no credential is present", async () => {
      executeCommand.mockResolvedValue(bashOutput({ stdout: "absent\n" }));
      await expect(AcpService.getAuthStatus("pi")).resolves.toBe(
        "unauthenticated",
      );
    });
  });

  it("→ unknown for an unprobeable provider, without running any command", async () => {
    await expect(AcpService.getAuthStatus("openhands")).resolves.toBe(
      "unknown",
    );
    expect(executeCommand).not.toHaveBeenCalled();
  });
});

describe("AcpService.discoverModels", () => {
  it("sends the built-in agent and the saved secrets by reference", async () => {
    discoverModels.mockResolvedValue({ current_model_id: "default" });

    await expect(
      AcpService.discoverModels("claude-code", ["ANTHROPIC_API_KEY"]),
    ).resolves.toEqual({ current_model_id: "default" });

    expect(discoverModels).toHaveBeenCalledWith({
      agent_settings: { agent_kind: "acp", acp_server: "claude-code" },
      secrets: {
        ANTHROPIC_API_KEY: expect.objectContaining({
          kind: "LookupSecret",
          url: "/api/settings/secrets/ANTHROPIC_API_KEY",
        }),
      },
    });
  });
});

describe("AcpService.scanLocalAgents", () => {
  const prefix = "D:\\Program Files\\nodejs";
  const shim = win32.join(prefix, "opencode.cmd");

  async function scanOpenCode(
    platform: string,
    candidates: string[],
    files: Record<string, string> = {},
  ) {
    executeCommand.mockImplementation(async (command: string) => {
      if (command === "opencode --version") {
        return bashOutput({ stdout: "2.4.5\n" });
      }
      const encoded = command.match(/Buffer\.from\('([^']+)'/);
      if (!encoded) return bashOutput({ exit_code: 1 });
      const logs: string[] = [];
      try {
        runInNewContext(Buffer.from(encoded[1], "base64").toString(), {
          require: (name: string) => {
            if (name === "path") return win32;
            if (name === "fs")
              return {
                existsSync: (path: string) => path in files,
                readFileSync: (path: string) => {
                  if (!(path in files)) throw new Error("File not found");
                  return files[path];
                },
              };
            if (name === "child_process")
              return {
                spawnSync: (_lookup: string, args: string[]) => ({
                  status: args[0] === "opencode" ? 0 : 1,
                  stdout: candidates.join("\n"),
                }),
              };
            throw new Error("Module unavailable");
          },
          process: {
            platform,
            execPath: process.execPath,
            env: {},
            exit: () => {
              throw new Error("Probe failed");
            },
          },
          console: { log: (value: string) => logs.push(value) },
        });
        return bashOutput({ stdout: logs.join("\n") });
      } catch {
        return bashOutput({ exit_code: 1 });
      }
    });

    const agents = await AcpService.scanLocalAgents();
    return agents.find((agent) => agent.providerKey === "opencode")!;
  }

  it.each([
    ["@opencode/cli", "bin/opencode.exe", true],
    ["opencode-ai", "bin/opencode", false],
  ] as const)(
    "imports the %s package entry point without cmd quoting",
    async (name, bin, native) => {
      const pkg = win32.join(prefix, "node_modules", name);
      const entry = win32.resolve(pkg, bin);
      const opencode = await scanOpenCode("win32", [shim], {
        [win32.join(pkg, "package.json")]: JSON.stringify({
          bin: { opencode: bin },
        }),
        [entry]: "",
      });

      expect(opencode).toMatchObject({
        installed: true,
        command: native ? entry : process.execPath,
        args: native ? ["acp"] : [entry, "acp"],
      });
    },
  );

  it.each([
    ["win32", "D:\\Program Files\\OpenCode\\opencode.exe"],
    ["linux", "/opt/opencode/bin/opencode"],
  ])("keeps a standalone executable on %s", async (platform, executable) => {
    const opencode = await scanOpenCode(platform, [executable]);

    expect(opencode).toMatchObject({ command: executable, args: ["acp"] });
  });

  it.skipIf(process.platform !== "win32")(
    "preserves ACP stdio through a non-npm Windows shim with spaces",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "opencode shim "));
      try {
        const script = join(dir, "agent.cjs");
        const customShim = join(dir, "opencode.cmd");
        writeFileSync(
          script,
          `let input='';process.stdin.on('data',chunk=>{input+=chunk;if(input.includes('\\n')){const request=JSON.parse(input);console.log(JSON.stringify({jsonrpc:'2.0',id:request.id,result:{method:request.method,args:process.argv.slice(2)}}));process.exit(0)}});`,
        );
        writeFileSync(
          customShim,
          `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
        );
        const opencode = await scanOpenCode("win32", [customShim]);

        const output = execFileSync(opencode.command!, opencode.args, {
          input: '{"jsonrpc":"2.0","id":7,"method":"initialize"}\n',
          timeout: 5000,
        });

        expect(JSON.parse(output.toString())).toMatchObject({
          id: 7,
          result: { method: "initialize", args: ["acp"] },
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
