import { defineConfig } from "@playwright/test";

// The probe of the failure capture (scripts/capture-probe.test.sh): no server, no fork. One test fails on purpose after the page
// has been told, by a fork-shaped error answer, a fake fork source. Same trace and output folder as the real runs.
export default defineConfig({
  testDir: ".",
  testMatch: /leak\.probe\.ts$/,
  workers: 1,
  timeout: 30_000,
  outputDir: "../../logs/test-results",
  use: { trace: "retain-on-failure", screenshot: "only-on-failure" },
});
