import { defineConfig } from "@playwright/test";
import micho from "./playwright.micho.config";

// Give threshold fixtures fresh state without erasing companion smoke artifacts.
export default defineConfig({
  ...micho,
  testMatch: "micho-condensation.spec.ts",
  outputDir: "test-results-micho-condensation",
});
