import { defineConfig, devices } from "@playwright/test";
import { webBaseUrl, webPort } from "./lib/webPort";

// Port from TUTELA_WEB_PORT (3000 when unset), checked in lib/webPort.ts; scripts/page-path.sh derives it from FORK_PORT.
const port = webPort(process.env.TUTELA_WEB_PORT);
const baseUrl = webBaseUrl(process.env.TUTELA_WEB_PORT);

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/warm-up.ts",
  timeout: 60_000,
  use: { baseURL: baseUrl, ...devices["Desktop Chrome"] },
  webServer: {
    command: `npx next dev --hostname 127.0.0.1 --port ${port}`,
    url: `${baseUrl}/region`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
