import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getStandaloneOnrampUrl, loadCryptoOnrampAndInitialize, loadStripeOnramp } from "./stripe-crypto";

const privyDir = path.join(__dirname, "../../node_modules/@privy-io/react-auth/dist/esm");
const privyFiles = () => readdirSync(privyDir).filter((f) => f.endsWith(".mjs"));

afterEach(() => vi.unstubAllGlobals());

describe("the Stripe stand-in", () => {
  it("fails loudly on every call, and adds no script and no request, also on import", async () => {
    const fetch = vi.fn();
    const createElement = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("document", { createElement, querySelectorAll: () => [], head: { appendChild: createElement } });
    vi.resetModules();
    await import("./stripe-crypto");
    await expect(loadCryptoOnrampAndInitialize()).rejects.toThrow("Card purchase is not part of this site.");
    await expect(loadStripeOnramp()).rejects.toThrow("Card purchase is not part of this site.");
    expect(() => getStandaloneOnrampUrl()).toThrow("Card purchase is not part of this site.");
    expect(fetch).not.toHaveBeenCalled();
    expect(createElement).not.toHaveBeenCalled();
  });

  it("takes the place of @stripe/crypto for every build in next.config.ts", () => {
    const config = readFileSync(path.join(__dirname, "../../next.config.ts"), "utf8");
    expect(config).toContain('resolveAlias: { "@stripe/crypto": "./lib/shims/stripe-crypto.ts" }');
  });
});

describe("a wallet-only Connect never reaches Stripe in the installed Privy", () => {
  it("loads @stripe/crypto only by a lazy import inside the card purchase screen, and that screen only by a lazy import", () => {
    const users = privyFiles().filter((f) => readFileSync(path.join(privyDir, f), "utf8").includes("@stripe/"));
    expect(users).toHaveLength(1);
    expect(users[0]).toMatch(/^FiatOnrampScreen-/);
    const screen = readFileSync(path.join(privyDir, users[0]!), "utf8");
    expect(screen).not.toMatch(/from\s*["']@stripe\//);
    expect(screen).toContain('import("@stripe/crypto")');
    for (const f of privyFiles()) {
      const src = readFileSync(path.join(privyDir, f), "utf8");
      expect(src, f).not.toMatch(new RegExp(`from\\s*["']\\./${users[0]!.replace(".", "\\.")}["']`));
    }
  });

  it("the site's Privy setup is wallet login only, with no embedded wallet and no funding screen", () => {
    const root = readFileSync(path.join(__dirname, "../../app/PrivyRoot.tsx"), "utf8");
    expect(root).toContain('loginMethods: ["wallet"]');
    expect(root).toContain('embeddedWallets: { ethereum: { createOnLogin: "off" }, solana: { createOnLogin: "off" } }');
    expect(root).not.toMatch(/fundWallet|useFundWallet|fundingMethodConfig|Onramp/i);
  });
});
