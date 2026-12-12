import { defineConfig, devices } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(tmpdir(), "opencode");
mkdirSync(root, { recursive: true });
const runDir =
  process.env.MICHO_LIVE_RUN_DIR ?? mkdtempSync(join(root, "micho-live-"));
const port = Number(process.env.MICHO_LIVE_PORT ?? 24200);
const key =
  process.env.MICHO_LIVE_SESSION_KEY ?? randomBytes(32).toString("hex");
process.env.MICHO_LIVE_SESSION_KEY = key;
process.env.LIVE_E2E_SESSION_API_KEY = key;
process.env.MICHO_LIVE_BASE_URL = `http://127.0.0.1:${port}`;
process.env.LIVE_E2E_BACKEND_URL = process.env.MICHO_LIVE_BASE_URL;
process.env.MICHO_LIVE_RUN_DIR = runDir;

export default defineConfig({
  testDir: "./tests/e2e/live",
  testMatch: "micho-companion.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 180000,
  outputDir: "test-results-micho-live",
  reporter: [["list"]],
  use: {
    baseURL: process.env.MICHO_LIVE_BASE_URL,
    trace: "off",
    video: process.env.MICHO_LIVE_RECORD_VIDEO === "on" ? "on" : "off",
    ...devices["Desktop Chrome"],
    launchOptions: process.env.CONTROL_OPENHANDS_BROWSER
      ? { executablePath: process.env.CONTROL_OPENHANDS_BROWSER }
      : {},
  },
  webServer: {
    command: "node tests/e2e/live/scripts/start-micho-stack.mjs",
    url: `${process.env.MICHO_LIVE_BASE_URL}/server_info`,
    timeout: 180000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 15000 },
    env: {
      MICHO_LIVE_PORT: String(port),
      MICHO_LIVE_SESSION_KEY: key,
      MICHO_LIVE_RUN_DIR: runDir,
    },
  },
});
