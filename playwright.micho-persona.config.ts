import { defineConfig } from "@playwright/test";
import micho from "./playwright.micho.config";

export default defineConfig({
  ...micho,
  testMatch: "micho-persona.spec.ts",
  outputDir: "test-results-micho-persona",
});
