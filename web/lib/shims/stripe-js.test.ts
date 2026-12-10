import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadStripe } from "./stripe-js";

const privyDir = path.join(__dirname, "../../node_modules/@privy-io/react-auth/dist/esm");
const privyFiles = () => readdirSync(privyDir).filter((f) => f.endsWith(".mjs"));

afterEach(() => vi.unstubAllGlobals());

describe("the Stripe stand-in", () => {
  it("fails loudly and adds no script and no request", async () => {
    const fetch = vi.fn();
    const createElement = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("document", { createElement, querySelectorAll: () => [] });
    await expect(loadStripe()).rejects.toThrow("Card purchase is not part of this site.");
    expect(fetch).not.toHaveBeenCalled();
    expect(createElement).not.toHaveBeenCalled();
  });

  it("is set for every build in next.config.ts", () => {
    const config = readFileSync(path.join(__dirname, "../../next.config.ts"), "utf8");
    expect(config).toMatch(/resolveAlias: \{ "@stripe\/stripe-js": "\.\/lib\/shims\/stripe-js\.ts" \}/);
  });
});

describe("a wallet-only Connect never reaches Stripe in the installed Privy", () => {
  it("loads @stripe/crypto only by a lazy import inside the card purchase screen, and that screen only by a lazy import", () => {
    const users = privyFiles().filter((f) => readFileSync(path.join(privyDir, f), "utf8").includes("@stripe/crypto"));
    expect(users).toHaveLength(1);
    expect(users[0]).toMatch(/^FiatOnrampScreen-/);
    const screen = readFileSync(path.join(privyDir, users[0]!), "utf8");
    expect(screen).not.toMatch(/from\s*["']@stripe\/crypto["']/);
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
