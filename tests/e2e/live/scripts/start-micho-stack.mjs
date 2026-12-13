import { mkdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../../../../scripts/dev-with-automation.mjs";

const root = process.env.MICHO_LIVE_RUN_DIR;
const port = Number(process.env.MICHO_LIVE_PORT);
if (!root || !Number.isInteger(port))
  throw new Error("Missing isolated Micho run configuration");
const home = join(root, "home");
const workspace = join(root, "workspace");
mkdirSync(home, { recursive: true });
mkdirSync(workspace, { recursive: true });
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  OH_CANVAS_SAFE_STATE_DIR: join(root, "state"),
  OH_MEMORY_STATE_DIR: join(root, "state", "memory"),
  OH_CANVAS_SAFE_BACKEND_PORT: String(port + 1),
  OH_CANVAS_SAFE_AUTOMATION_PORT: String(port + 2),
  OH_CANVAS_SAFE_VITE_PORT: String(port + 3),
  OH_MEMORY_PORT: String(port + 4),
  LOCAL_BACKEND_API_KEY: process.env.MICHO_LIVE_SESSION_KEY,
  VITE_WORKING_DIR: workspace,
  SESSION_API_KEY: process.env.MICHO_LIVE_SESSION_KEY,
  OH_SESSION_API_KEYS_0: process.env.MICHO_LIVE_SESSION_KEY,
  OH_MEMORY_ENABLED: "true",
  DO_NOT_TRACK: "1",
  VITE_DO_NOT_TRACK: "1",
  AGENT_CANVAS_DISABLE_TELEMETRY: "1",
  VITE_ENABLE_BROWSER_TOOLS: "false",
});
// The test supplies its credential to the isolated server through the profile API;
// no unrelated operator credential should enter the launched agent environment.
for (const name of Object.keys(process.env)) {
  if (/^(?:AZURE|OPENAI|ANTHROPIC|DEEPSEEK).*?(?:KEY|TOKEN)$/.test(name))
    delete process.env[name];
}
for (const name of [
  "OH_AGENT_SERVER_LOCAL_PATH",
  "OH_AGENT_SERVER_GIT_REF",
  "OH_AUTOMATION_LOCAL_PATH",
  "OH_AUTOMATION_GIT_REF",
])
  delete process.env[name];
// Only this explicit test override may select a development SDK. Normal runs
// still test the pinned release and never inherit the operator's local checkout.
if (process.env.MICHO_LIVE_AGENT_SERVER_PATH)
  process.env.OH_AGENT_SERVER_LOCAL_PATH =
    process.env.MICHO_LIVE_AGENT_SERVER_PATH;
process.argv = [process.execPath, process.argv[1], "--port", String(port)];
await main({
  staticMode: true,
  staticDir: fileURLToPath(new URL("../../../../build", import.meta.url)),
  mode: "micho-live",
  onServiceLog: (name, line) => {
    if (name !== "memory") return;
    for (const item of line.split(/\r?\n/)) {
      try {
        const data = JSON.parse(item);
        if (data.type === "micho-model-error") {
          const failure = JSON.stringify({
            type: data.type,
            stage: data.stage,
            code: data.code,
            status: data.status,
            fields: data.fields,
            types: data.types,
          });
          appendFileSync(
            join(root, "micho-model-errors.jsonl"),
            `${failure}\n`,
            { mode: 0o600 },
          );
          console.error(failure);
        }
      } catch {
        /* Never print arbitrary service text or credentials. */
      }
    }
  },
});
