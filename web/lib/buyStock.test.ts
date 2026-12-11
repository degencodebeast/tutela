import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AERODROME_BUY_URL, AERODROME_POOL_SYMBOLS, buyOnAerodrome } from "./buyStock";

const repo = path.join(import.meta.dirname, "..", "..");
const read = (...p: string[]) => readFileSync(path.join(repo, ...p), "utf8");
const TOKEN = "0xF668e21993f0ACd7ab00BB1cFbAeD0df28A3C8EC";
const TEMPLATE = "https://example.test/swap?token={token}";

describe("buy a stock on Aerodrome", () => {
  it("has the Aerodrome link format set to a real https address with the token's place", () => {
    // Fails until the controller gives the browser-verified format. Never guess it.
    expect(AERODROME_BUY_URL, "AERODROME_BUY_URL is still the placeholder").not.toBeNull();
    expect(AERODROME_BUY_URL).toMatch(/^https:\/\/\S+\{token\}\S*$/);
  });
  it("lists the stocks that have an Aerodrome pool: the pools the mainnet deploy script names", () => {
    const script = read("contracts", "script", "DeployMainnet.s.sol");
    const named = [...script.matchAll(/p\[\d+\] = 0x[0-9a-fA-F]{40}; \/\/ (\w+)/g)].map((m) => m[1]);
    expect([...AERODROME_POOL_SYMBOLS].sort()).toEqual([...named].sort());
    expect(named).toHaveLength(8);
  });
  it("leaves no stock without a pool: every stock reserve the backend lists is in the pool list", () => {
    const go = read("backend", "internal", "loan", "positions.go");
    const symbols = [...(/var reserveSymbols = map\[int\]string\{([^}]*)\}/.exec(go)?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]!).filter((s) => s !== "USDC");
    expect(symbols).toHaveLength(8);
    expect(symbols.filter((s) => !AERODROME_POOL_SYMBOLS.includes(s))).toEqual([]);
  });
  it("builds the link from the token address of the stock and nothing else, never from its name", () => {
    const r = buyOnAerodrome({ symbol: "NVDAc", underlying: TOKEN }, TEMPLATE);
    expect(r).toEqual({ kind: "link", href: `https://example.test/swap?token=${TOKEN}` });
    expect(JSON.stringify(r)).not.toContain("NVDAc");
  });
  it("gives the short token address to copy while the link format is not set", () => {
    expect(buyOnAerodrome({ symbol: "NVDAc", underlying: TOKEN }, null)).toEqual({ kind: "address", short: "0xF668...C8EC", full: TOKEN });
  });
  it("gives nothing for a stock with no pool, a bad address or a format that is not https", () => {
    expect(buyOnAerodrome({ symbol: "XYZc", underlying: TOKEN }, TEMPLATE)).toBeNull();
    expect(buyOnAerodrome({ symbol: "NVDAc", underlying: "0x12" }, TEMPLATE)).toBeNull();
    expect(buyOnAerodrome({ symbol: "NVDAc", underlying: TOKEN }, "http://example.test/{token}")).toEqual({ kind: "address", short: "0xF668...C8EC", full: TOKEN });
    expect(buyOnAerodrome(undefined, TEMPLATE)).toBeNull();
  });
});
