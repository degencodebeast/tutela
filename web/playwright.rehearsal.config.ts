import { defineConfig, devices } from "@playwright/test";
import { webBaseUrl, webPort } from "./lib/webPort";

// The rehearsal's own Playwright config (scripts/rehearsal.sh): one spec, one worker, a long limit for each step (a cold fork
// is slow on the first sale). It serves the production build the way playwright.config.ts does. The usual `npm run test:e2e` never
// runs this folder.
const port = webPort(process.env.TUTELA_WEB_PORT);
const baseUrl = webBaseUrl(process.env.TUTELA_WEB_PORT);
const startOnly = process.env.TUTELA_START_ONLY === "1";
const serve = `npx next start --hostname 127.0.0.1 --port ${port}`;

export default defineConfig({
  testDir: "./rehearsal",
  globalSetup: "./e2e/warm-up.ts",
  workers: 1,
  fullyParallel: false,
  timeout: 15 * 60_000,
  expect: { timeout: 15_000 },
  retries: 0,
  outputDir: "../logs/rehearsal-results",
  use: { baseURL: baseUrl, ...devices["Desktop Chrome"], trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: {
    // A test build: the page uses the injected test wallets in place of Privy (lib/walletDriver.ts; refused with the mainnet config).
    command: startOnly ? serve : `TUTELA_TEST_WALLET=1 npx next build && ${serve}`,
    url: `${baseUrl}/region`,
    reuseExistingServer: false,
    timeout: 300_000,
  },
});
