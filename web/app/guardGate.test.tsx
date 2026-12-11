import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { HealthResult } from "./health/HealthResult";
import LoanFormTarget from "./loan/page";
import LoanPage from "./loan/[address]/page";
import StartPage from "./page";
import { ForkLabel } from "./ForkLabel";
import { CONFIGS } from "@/lib/sharedConfig";

/** Renders a server component tree, async children included, to its HTML. */
async function renderToStaticMarkup(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const saved = { config: process.env.TUTELA_CONFIG };

// The committed mainnet config now names the deployed guard. These tests need the state before a deploy, so they run
// against a copy of it with the deployment keys removed, swapped into the build's config map and put back after.
const committedMainnet = CONFIGS["config/tutela.mainnet.json"];

afterEach(() => {
  (CONFIGS as Record<string, unknown>)["config/tutela.mainnet.json"] = committedMainnet;
  for (const [key, value] of [["TUTELA_CONFIG", saved.config]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function useConfig(file: "config/tutela.json" | "config/tutela.mainnet.json") {
  process.env.TUTELA_CONFIG = file;
}

/** The mainnet config as it was before the deploy: no deployment record, no guard ABI. */
function useMainnetWithoutGuard() {
  const { deployment: _d, guardAbi: _a, ...bare } = committedMainnet as Record<string, unknown>;
  (CONFIGS as Record<string, unknown>)["config/tutela.mainnet.json"] = bare;
  process.env.TUTELA_CONFIG = "config/tutela.mainnet.json";
}

const loan = {
  address: "0x00000000000000000000000000000000000000a1",
  healthFactor: "1.31",
  healthFactorWad: 1_310_000_000_000_000_000n,
  collateralUsd: "1234.56",
  debtUsdc: "789.01",
  marginPercent: "17.5",
  stocks: [],
};

describe("health result", () => {
  it("shows Your loan? Set up a guard when a guard is deployed (fork)", async () => {
    const html = await renderToStaticMarkup(<HealthResult loan={loan} dataLabel="Replay on a copy of Base" guardDeployed />);
    expect(html).toContain("Your loan? Set up a guard");
    expect(html).not.toContain("Protect this loan");
    expect(html).toContain(`href="/loan/${loan.address}"`);
    expect(html).toContain("Replay on a copy of Base");
  });

  it("hides Your loan? Set up a guard and its link while no guard is deployed, and shows no fork label", async () => {
    const html = await renderToStaticMarkup(<HealthResult loan={loan} dataLabel={null} guardDeployed={false} />);
    expect(html).not.toContain("Your loan? Set up a guard");
    expect(html).not.toContain("/loan/");
    expect(html).not.toContain("Replay on a copy of Base");
    expect(html).toContain("1.31");
  });
});

describe("loan routes while no guard is deployed (mainnet config)", () => {
  it("/loan/<address> shows a plain Not deployed yet page: no form, no input, no script", async () => {
    useMainnetWithoutGuard();
    const html = await renderToStaticMarkup(await LoanPage({ params: Promise.resolve({ address: loan.address }) }));
    expect(html).toContain("Tutela isn&#x27;t live yet");
    // The header's theme button and the site wallet are not loan controls: leave them out of the check.
    const page = html.replace(/<button type="button" class="t-theme-btn"[\s\S]*?<\/button>/, "").replace(/<div class="t-head-wallet"[\s\S]*?<\/span><\/div>/, "");
    expect(page).not.toMatch(/<form|<input|<button|<script|wallet/i);
    expect(html).not.toContain("Protect");
  });

  it("/loan/<not an address> shows the same page, not a not-found", async () => {
    useMainnetWithoutGuard();
    const html = await renderToStaticMarkup(await LoanPage({ params: Promise.resolve({ address: "word" }) }));
    expect(html).toContain("Tutela isn&#x27;t live yet");
  });

  it("/loan?address=... shows the page instead of redirecting to the loan", async () => {
    useMainnetWithoutGuard();
    const html = await renderToStaticMarkup(await LoanFormTarget({ searchParams: Promise.resolve({ address: loan.address }) }));
    expect(html).toContain("Tutela isn&#x27;t live yet");
  });
});

describe("start page", () => {
  it("fork mode: Check a loan goes to /health, which shows any wallet's loan", async () => {
    useConfig("config/tutela.json");
    const html = await renderToStaticMarkup(await StartPage());
    expect(html).toContain('action="/health"');
    expect(html).not.toContain('action="/loan"');
  });

  it("mainnet mode with the deployed guard: Check a loan goes to /health, never to /loan", async () => {
    useConfig("config/tutela.mainnet.json");
    const html = await renderToStaticMarkup(await StartPage());
    expect(html).toContain('action="/health"');
    expect(html).not.toContain('action="/loan"');
  });

  it("mainnet mode before a guard is deployed: Check a loan goes to /health", async () => {
    useMainnetWithoutGuard();
    const html = await renderToStaticMarkup(await StartPage());
    expect(html).toContain('action="/health"');
    expect(html).not.toContain('action="/loan"');
  });
});

describe("fork label", () => {
  it("is not shown in mainnet mode", async () => {
    useConfig("config/tutela.mainnet.json");
    expect(await ForkLabel()).toBeNull();
  });

  it("is shown in fork mode", async () => {
    useConfig("config/tutela.json");
    expect(await renderToStaticMarkup((await ForkLabel())!)).toContain("Replay on a copy of Base");
  });
});
