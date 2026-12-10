import { defineConfig, devices } from "@playwright/test";
import { webBaseUrl, webPort } from "./lib/webPort";

// Port from TUTELA_WEB_PORT (3000 when unset), checked in lib/webPort.ts; scripts/page-path.sh derives it from FORK_PORT.
const port = webPort(process.env.TUTELA_WEB_PORT);
const baseUrl = webBaseUrl(process.env.TUTELA_WEB_PORT);

// TUTELA_START_ONLY=1: serve the build that already exists (the region step of the verify skill runs a second country
// against the same build). Any other value or unset: build first, then serve.
const startOnly = process.env.TUTELA_START_ONLY === "1";
const writeSpecs = /(loan-guard|borrow)\.spec\.ts$/;
const serve = `npx next start --hostname 127.0.0.1 --port ${port}`;

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/warm-up.ts",
  // One worker, and the specs that write to the fork in their own project that starts after the read specs: loan-guard.spec
  // and borrow.spec both send transactions to the one fork, and loan-guard.spec replaces the code of the shared AAPLc token,
  // so two spec files must never run at the same time. The read specs run first, before the long write specs.
  // A spec that must run in parallel gets its own dev account and never shares snapshot, revert or setCode on a shared contract.
  workers: 1,
  timeout: 60_000,
  // A failing test keeps its trace, screenshot and the e2e/capture.ts record under logs/, beside the run's other logs.
  outputDir: "../logs/test-results",
  use: { baseURL: baseUrl, ...devices["Desktop Chrome"], trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    { name: "read", testIgnore: writeSpecs },
    { name: "write", testMatch: writeSpecs, dependencies: ["read"] },
  ],
  webServer: {
    // A production build, served by `next start`: no page is compiled while a test runs, so nothing rebuilds when a
    // file under config/ changes (a fork deploy rewrites config/abi). The build runs after the fork deploy.
    // A test build: the page uses the injected test wallets in place of Privy (lib/walletDriver.ts; refused with the mainnet config).
    command: startOnly ? serve : `TUTELA_TEST_WALLET=1 npx next build && ${serve}`,
    url: `${baseUrl}/region`,
    reuseExistingServer: false,
    timeout: 300_000,
  },
});
