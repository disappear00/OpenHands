import { ACPClient, BashClient } from "@openhands/typescript-client/clients";
import type {
  ACPModelDiscovery,
  BashOutput,
} from "@openhands/typescript-client";
import { buildCustomSecrets } from "../agent-server-adapter";
import { getAgentServerClientOptions } from "../agent-server-client-options";

export type AcpAuthStatus = "authenticated" | "unauthenticated" | "unknown";

export interface LocalAcpAgentStatus {
  providerKey: "opencode" | "pi" | "hermes";
  profileServer: "opencode" | "pi" | "custom";
  profileCommand: string | null;
  profileArgs: string[];
  name: string;
  executable: string;
  installed: boolean;
  version: string | null;
  managed: boolean;
  command: string | null;
  args: string[];
}

export interface ManagedAcpInstallResult {
  providerKey: LocalAcpAgentStatus["providerKey"];
  version: string | null;
  command: string;
  args: string[];
}

const LOCAL_ACP_AGENTS = [
  {
    providerKey: "opencode" as const,
    profileServer: "custom" as const,
    name: "OpenCode",
    executable: "opencode",
    profileCommand: "opencode",
    profileArgs: ["acp"],
    detectCommand: "opencode --version",
    installCommand: "npx --yes --prefer-offline opencode-ai@1.18.23 --version",
  },
  {
    providerKey: "pi" as const,
    profileServer: "custom" as const,
    name: "Pi-Agent",
    executable: "pi-acp",
    profileCommand: "npx",
    profileArgs: [
      "--yes",
      "--prefer-offline",
      "--package=pi-acp",
      "--package=@earendil-works/pi-coding-agent",
      "pi-acp",
    ],
    detectCommand: "pi --version",
    installCommand:
      "npx --yes --prefer-offline --package=pi-acp@0.0.33 --package=@earendil-works/pi-coding-agent@0.83.0 pi-acp --version",
  },
  {
    providerKey: "hermes" as const,
    profileServer: "custom" as const,
    name: "Hermes Agent",
    executable: "hermes",
    profileCommand: "hermes",
    profileArgs: ["acp"],
    detectCommand: "hermes acp --check",
    // uvx installs Hermes and its ACP extra into its managed cache, without
    // requiring a global Python package or modifying the user's PATH.
    installCommand:
      "uvx --python 3.13 --from hermes-agent[acp] hermes-acp --check",
  },
] as const;

// Hard cap (seconds) for a single detection command. These are fast local
// status checks (no npx download), so 10s is ample for a healthy CLI while
// keeping the onboarding spinner short before falling back to "unknown".
const PROBE_TIMEOUT_SECONDS = 10;
const INSTALL_TIMEOUT_SECONDS = 180;

function managedInstallCommand(
  providerKey: LocalAcpAgentStatus["providerKey"],
): string {
  const scripts: Record<LocalAcpAgentStatus["providerKey"], string> = {
    opencode: `const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');const root=process.env.OH_CANVAS_SAFE_STATE_DIR||path.join(os.homedir(),'.openhands','agent-canvas');const dir=path.join(root,'agents','opencode');fs.mkdirSync(dir,{recursive:true});const npm=process.platform==='win32'?'npm.cmd':'npm';const r=cp.spawnSync(npm,['install','--prefix',dir,'--no-package-lock','--no-save','opencode-ai@1.18.23'],{encoding:'utf8'});if(r.status!==0){process.stderr.write(r.stderr||r.stdout||'install failed');process.exit(r.status||1)}const pkg=path.join(dir,'node_modules','opencode-ai'),man=JSON.parse(fs.readFileSync(path.join(pkg,'package.json'),'utf8')),bin=typeof man.bin==='string'?man.bin:man.bin.opencode,script=path.resolve(pkg,bin),command=process.execPath;const v=cp.spawnSync(command,[script,'--version'],{encoding:'utf8'});console.log(JSON.stringify({providerKey:'opencode',version:(v.stdout||'').trim(),command,args:[script,'acp']}));`,
    pi: `const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');const root=process.env.OH_CANVAS_SAFE_STATE_DIR||path.join(os.homedir(),'.openhands','agent-canvas');const dir=path.join(root,'agents','pi');fs.mkdirSync(dir,{recursive:true});const npm=process.platform==='win32'?'npm.cmd':'npm';const r=cp.spawnSync(npm,['install','--prefix',dir,'--no-package-lock','--no-save','pi-acp@0.0.33','@earendil-works/pi-coding-agent@0.83.0'],{encoding:'utf8'});if(r.status!==0){process.stderr.write(r.stderr||r.stdout||'install failed');process.exit(r.status||1)}const pkg=path.join(dir,'node_modules','pi-acp'),man=JSON.parse(fs.readFileSync(path.join(pkg,'package.json'),'utf8')),bin=typeof man.bin==='string'?man.bin:man.bin['pi-acp'],script=path.resolve(pkg,bin),command=process.execPath;const v=cp.spawnSync(command,[script,'--version'],{encoding:'utf8'});console.log(JSON.stringify({providerKey:'pi',version:(v.stdout||'').trim(),command,args:[script]}));`,
    hermes: `const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');const root=process.env.OH_CANVAS_SAFE_STATE_DIR||path.join(os.homedir(),'.openhands','agent-canvas');const dir=path.join(root,'agents','hermes'),venv=path.join(dir,'.venv');fs.mkdirSync(dir,{recursive:true});const uv=process.platform==='win32'?'uv.exe':'uv';let r=cp.spawnSync(uv,['venv','--python','3.13',venv],{encoding:'utf8'});if(r.status!==0){process.stderr.write(r.stderr||r.stdout||'venv failed');process.exit(r.status||1)}const python=path.join(venv,process.platform==='win32'?'Scripts/python.exe':'bin/python');r=cp.spawnSync(uv,['pip','install','--python',python,'hermes-agent[acp]'],{encoding:'utf8'});if(r.status!==0){process.stderr.write(r.stderr||r.stdout||'install failed');process.exit(r.status||1)}r=cp.spawnSync(python,['-m','acp_adapter','--check'],{encoding:'utf8'});if(r.status!==0){process.stderr.write(r.stderr||r.stdout||'ACP check failed');process.exit(r.status||1)}console.log(JSON.stringify({providerKey:'hermes',version:'managed',command:python,args:['-m','acp_adapter']}));`,
  };
  return `node -e "eval(Buffer.from('${btoa(scripts[providerKey])}','base64').toString())"`;
}

function managedProbeCommand(
  providerKey: LocalAcpAgentStatus["providerKey"],
): string {
  const script = `const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');const root=process.env.OH_CANVAS_SAFE_STATE_DIR||path.join(os.homedir(),'.openhands','agent-canvas');const id='${providerKey}',dir=path.join(root,'agents',id);let command,args;if(id==='hermes'){command=path.join(dir,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');args=['-m','acp_adapter'];if(fs.existsSync(command)&&cp.spawnSync(command,[...args,'--check'],{stdio:'ignore'}).status!==0)process.exit(1)}else{const pkg=path.join(dir,'node_modules',id==='pi'?'pi-acp':'opencode-ai'),man=JSON.parse(fs.readFileSync(path.join(pkg,'package.json'),'utf8')),bin=typeof man.bin==='string'?man.bin:man.bin[id==='pi'?'pi-acp':'opencode'];command=process.execPath;args=[path.resolve(pkg,bin),...(id==='pi'?[]:['acp'])]}if(!fs.existsSync(command)){process.exit(1)}console.log(JSON.stringify({command,args}));`;
  return `node -e "eval(Buffer.from('${btoa(script)}','base64').toString())"`;
}

// Python's Windows argv quoting is not cmd.exe quoting. For non-npm shims,
// let Node pass cmd's command line verbatim and inherit the ACP stdio pipes.
const WINDOWS_OPENCODE_SHIM_LAUNCHER = `
const cp = require('child_process');
const child = cp.spawn(process.env.ComSpec || 'cmd.exe',
  ['/d', '/s', '/c', '""' + process.argv[1] + '" acp"'],
  { stdio: 'inherit', windowsVerbatimArguments: true });
child.on('error', error => { console.error(error.message); process.exit(1); });
child.on('exit', code => process.exit(code ?? 1));
`;

function globalProfileProbeCommand(
  providerKey: LocalAcpAgentStatus["providerKey"],
): string {
  const scripts: Record<LocalAcpAgentStatus["providerKey"], string> = {
    // The Agent Server later launches this argv directly with
    // ``create_subprocess_exec``.  Returning the shell alias ``opencode`` is
    // unsafe here: the server process may have a different PATH from the
    // interactive terminal that performed discovery. Resolve the global
    // installation to a native binary or Node entry point, bypassing .cmd
    // shims that CreateProcess cannot execute or quote directly.
    opencode: `
const cp = require('child_process'), fs = require('fs'), path = require('path');
const lookup = process.platform === 'win32' ? 'where.exe' : 'which';
const r = cp.spawnSync(lookup, ['opencode'], { encoding: 'utf8' });
if (r.status !== 0) process.exit(1);
const candidates = (r.stdout || '').split(/\\r?\\n/).map(v => v.trim()).filter(Boolean);
const executable = candidates.find(v => /\\.exe$/i.test(v))
  || candidates.find(v => /\\.(cmd|bat)$/i.test(v)) || candidates[0];
if (!executable) process.exit(1);
if (process.platform === 'win32' && /\\.(cmd|bat)$/i.test(executable)) {
  let launch;
  for (const name of ['@opencode/cli', 'opencode-ai']) {
    try {
      const pkg = path.join(path.dirname(executable), 'node_modules', name);
      const manifest = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
      const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.opencode;
      if (!bin) continue;
      const entry = path.resolve(pkg, bin);
      if (!fs.existsSync(entry)) continue;
      launch = /\\.exe$/i.test(entry)
        ? { command: entry, args: ['acp'] }
        : { command: process.execPath, args: [entry, 'acp'] };
      break;
    } catch { /* Not this npm installation. */ }
  }
  console.log(JSON.stringify(launch || {
    command: process.execPath,
    args: ['-e', ${JSON.stringify(WINDOWS_OPENCODE_SHIM_LAUNCHER)}, executable]
  }));
} else {
  console.log(JSON.stringify({ command: executable, args: ['acp'] }));
}
`,
    pi: `const path=require('path'),fs=require('fs'),node=process.execPath,npx=path.join(path.dirname(node),'node_modules','npm','bin','npx-cli.js');if(!fs.existsSync(npx))process.exit(1);console.log(JSON.stringify({command:node,args:[npx,'-y','--prefer-offline','--package=pi-acp@0.0.33','--package=@earendil-works/pi-coding-agent@0.83.0','pi-acp']}))`,
    hermes: `console.log(JSON.stringify({command:'hermes',args:['acp']}))`,
  };
  // The script contains quotes and Windows paths. Encode it before passing it
  // through the Agent Server shell; otherwise PowerShell/cmd splits the
  // ``node -e`` payload and the global command probe silently fails.
  return `node -e "eval(Buffer.from('${btoa(scripts[providerKey])}','base64').toString())"`;
}

interface AcpAuthProbe {
  /** Shell command run on the (local) agent-server host to detect login. */
  command: string;
  /** Classify the command's output into an auth status. */
  classify: (out: BashOutput) => AcpAuthStatus;
}

/** Combined stdout+stderr — CLIs are inconsistent about which stream they use
 * (e.g. ``codex login status`` writes to stderr). */
function streams(out: BashOutput): string {
  return `${out.stdout ?? ""}\n${out.stderr ?? ""}`;
}

function commandVersion(output: BashOutput): string | null {
  const text = streams(output).trim();
  if (!text) return null;
  return (
    text
      .split(/\r?\n/)
      .find((line) => line.trim())
      ?.trim() ?? null
  );
}

// Claude Code: ``claude auth status --json`` prints {"loggedIn": bool, …}. The
// CLI exits non-zero when logged out, so we read the JSON, not the exit code.
// No parseable ``loggedIn`` (e.g. the CLI isn't installed → "command not
// found", empty stdout) ⇒ unknown, so onboarding shows the API-key fields
// rather than guessing.
function classifyClaude(out: BashOutput): AcpAuthStatus {
  let parsed: unknown;
  try {
    parsed = JSON.parse((out.stdout ?? "").trim());
  } catch {
    return "unknown";
  }
  const loggedIn = (parsed as { loggedIn?: unknown } | null)?.loggedIn;
  if (typeof loggedIn === "boolean") {
    return loggedIn ? "authenticated" : "unauthenticated";
  }
  return "unknown";
}

// Codex: ``codex login status`` prints "Logged in using …" / "Not logged in"
// (to stderr), so check both streams. Match "not logged in" first since it
// contains the "logged in" substring. Neither phrase (e.g. CLI missing) ⇒
// unknown.
function classifyCodex(out: BashOutput): AcpAuthStatus {
  const text = streams(out).toLowerCase();
  if (text.includes("not logged in")) return "unauthenticated";
  if (text.includes("logged in")) return "authenticated";
  return "unknown";
}

// Gemini CLI signs in via Google OAuth and Pi stores its logins in auth.json;
// neither has a status command, so we check for the credential directly. The
// command echoes present/absent and exits 0 either way; anything else (a shell
// failure) ⇒ unknown.
function classifyPresence(out: BashOutput): AcpAuthStatus {
  // The command echoes exactly `present` / `absent` to stdout, so match trimmed
  // stdout exactly. Reading only stdout (not stderr) means a stray shell
  // warning can't turn a real result into `unknown`.
  const text = (out.stdout ?? "").trim();
  if (text === "present") return "authenticated";
  if (text === "absent") return "unauthenticated";
  return "unknown";
}

// Per-provider login detection, keyed by ``acp_server`` / OnboardingAgentId.
// Providers absent here (OpenHands, custom, unknown) report ``unknown``.
const ACP_AUTH_PROBES: Record<string, AcpAuthProbe> = {
  "claude-code": {
    command: "claude auth status --json",
    classify: classifyClaude,
  },
  codex: {
    command: "codex login status",
    classify: classifyCodex,
  },
  "gemini-cli": {
    command:
      'test -f "$HOME/.gemini/oauth_creds.json" && echo present || echo absent',
    classify: classifyPresence,
  },
  // Pi seeds an empty ``{}`` auth.json on first run, so require an entry.
  pi: {
    command:
      '{ [ -n "$ANTHROPIC_API_KEY" ] || grep -qs \'"type"\' "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/auth.json"; } && echo present || echo absent',
    classify: classifyPresence,
  },
};

/**
 * Detects whether the selected ACP provider is already logged in — entirely
 * client-side, with **no dedicated agent-server endpoint**. It runs the
 * provider's own status command (or, for Gemini and Pi, a credentials check)
 * through the existing agent-server bash endpoint and classifies the output.
 *
 * Gated by the caller to **local backends**: the command runs wherever the
 * agent-server runs, and on a user's own machine the provider CLIs and
 * credential files live at their standard paths. No prompt is sent, so no model
 * tokens are spent. A provider that can't be classified — CLI not installed,
 * unexpected output, or the bash call failing — comes back as ``unknown`` so
 * onboarding falls back to the API-key fields rather than a misleading banner.
 */
class AcpService {
  /**
   * Probe the local Agent Server host for the ACP CLIs that Canvas supports.
   * The browser never scans its own machine: BashClient executes these fixed,
   * read-only probes where the selected Agent Server is running.
   */
  static async scanLocalAgents(): Promise<LocalAcpAgentStatus[]> {
    const results = await Promise.all(
      LOCAL_ACP_AGENTS.map(async (agent) => {
        const clientOptions = getAgentServerClientOptions();
        let output: BashOutput | null = null;
        let managedOutput: BashOutput | null = null;
        let globalCommand: { command: string; args: string[] } | null = null;
        try {
          output = await new BashClient(clientOptions).executeCommand(
            agent.detectCommand,
            undefined,
            PROBE_TIMEOUT_SECONDS,
          );
        } catch {
          // A missing global command is an expected scan result.
        }
        if (output?.exit_code === 0) {
          try {
            const globalProbe = await new BashClient(
              clientOptions,
            ).executeCommand(
              globalProfileProbeCommand(agent.providerKey),
              undefined,
              PROBE_TIMEOUT_SECONDS,
            );
            const line = [...(globalProbe.stdout ?? "").split(/\r?\n/)]
              .reverse()
              .find((value) => value.trim().startsWith("{"));
            const parsed = JSON.parse(line ?? "") as {
              command?: unknown;
              args?: unknown;
            };
            if (
              typeof parsed.command === "string" &&
              Array.isArray(parsed.args)
            ) {
              globalCommand = {
                command: parsed.command,
                args: parsed.args.filter(
                  (value): value is string => typeof value === "string",
                ),
              };
            }
          } catch {
            // A global command can be detected even when its import command is unavailable.
          }
        }
        try {
          managedOutput = await new BashClient(clientOptions).executeCommand(
            managedProbeCommand(agent.providerKey),
            undefined,
            PROBE_TIMEOUT_SECONDS,
          );
        } catch {
          // A missing managed runtime is an expected scan result.
        }
        let managedCommand: { command: string; args: string[] } | null = null;
        if (managedOutput?.exit_code === 0) {
          try {
            const line = [...(managedOutput.stdout ?? "").split(/\r?\n/)]
              .reverse()
              .find((value) => value.trim().startsWith("{"));
            const parsed = JSON.parse(line ?? "") as {
              command?: unknown;
              args?: unknown;
            };
            if (
              typeof parsed.command === "string" &&
              Array.isArray(parsed.args)
            ) {
              managedCommand = {
                command: parsed.command,
                args: parsed.args.filter(
                  (value): value is string => typeof value === "string",
                ),
              };
            }
          } catch {
            // An incomplete probe result is treated as unmanaged.
          }
        }
        return {
          providerKey: agent.providerKey,
          name: agent.name,
          executable: agent.executable,
          profileServer: agent.profileServer,
          profileCommand: agent.profileCommand,
          profileArgs: [...agent.profileArgs],
          installed: output?.exit_code === 0,
          version: output?.exit_code === 0 ? commandVersion(output) : null,
          managed: managedOutput?.exit_code === 0,
          command: managedCommand?.command ?? globalCommand?.command ?? null,
          args: managedCommand?.args ?? globalCommand?.args ?? [],
        } satisfies LocalAcpAgentStatus;
      }),
    );
    return results;
  }

  /** Download a fixed, trusted ACP package through the local Agent Server host. */
  static async installLocalAgent(
    providerKey: LocalAcpAgentStatus["providerKey"],
  ): Promise<ManagedAcpInstallResult> {
    const agent = LOCAL_ACP_AGENTS.find(
      ({ providerKey: key }) => key === providerKey,
    );
    if (!agent) throw new Error("Unsupported local ACP agent");
    const output = await new BashClient(
      getAgentServerClientOptions(),
    ).executeCommand(
      managedInstallCommand(providerKey),
      undefined,
      INSTALL_TIMEOUT_SECONDS,
    );
    if (output.exit_code !== 0) {
      throw new Error(
        streams(output).trim() || `Failed to install ${agent.name}`,
      );
    }
    const result = [...(output.stdout ?? "").split(/\r?\n/)]
      .reverse()
      .find((line) => line.trim().startsWith("{"));
    try {
      const parsed = JSON.parse(result ?? "") as ManagedAcpInstallResult;
      if (
        parsed.providerKey !== providerKey ||
        typeof parsed.command !== "string" ||
        !Array.isArray(parsed.args)
      )
        throw new Error();
      return parsed;
    } catch {
      throw new Error(`Failed to read ${agent.name} installation result`);
    }
  }

  static async getAuthStatus(server: string): Promise<AcpAuthStatus> {
    const probe = ACP_AUTH_PROBES[server];
    if (!probe) return "unknown";
    const out = await new BashClient(
      getAgentServerClientOptions(),
    ).executeCommand(probe.command, undefined, PROBE_TIMEOUT_SECONDS);
    return probe.classify(out);
  }

  /**
   * Ask the (local) agent-server which models ``server`` offers and which one
   * it picks by default, given the saved secrets named in ``secretNames``.
   */
  static async discoverModels(
    server: string,
    secretNames: readonly string[],
  ): Promise<ACPModelDiscovery> {
    const { host, apiKey } = getAgentServerClientOptions();
    return new ACPClient({ host, apiKey }).discoverModels({
      agent_settings: { agent_kind: "acp", acp_server: server },
      secrets: buildCustomSecrets(secretNames.map((name) => ({ name }))),
    });
  }
}

export default AcpService;
