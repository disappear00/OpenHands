import { defineConfig } from "@playwright/test";
import micho from "./playwright.micho.config";

export default defineConfig({
  ...micho,
  testMatch: "micho-tools.spec.ts",
  outputDir: "test-results-micho-tools",
});
