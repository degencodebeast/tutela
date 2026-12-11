import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BuyStock } from "./BuyStock";

const NVDA = { symbol: "NVDAc", underlying: "0xb20000000000000000000078ee7ce2fE4908108C" };
const TSLA = { symbol: "TSLAc", underlying: "0xb2000000000000000000001e800a7f5189430cD0" };
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

describe("BuyStock", () => {
  it("shows 'Need NVDAc? Buy it on Aero' as a new-tab link, with the short token address and a Copy button beside it", () => {
    const html = renderToStaticMarkup(<BuyStock stock={NVDA} mode="mainnet" />);
    expect(html).toContain("Need NVDAc?");
    expect(html).toMatch(new RegExp(`<a [^>]*href="https://app\\.aero\\.xyz/swap\\?from=8453-${USDC}&amp;to=8453-${NVDA.underlying}"[^>]*>Buy it on Aero</a>`));
    expect(html).toMatch(/target="_blank"/);
    expect(html).toMatch(/rel="noopener noreferrer"/);
    expect(html).toContain("0xb200...108C");
    expect(html).toContain(">Copy<");
  });
  it("follows the selected stock", () => {
    const html = renderToStaticMarkup(<BuyStock stock={TSLA} mode="mainnet" />);
    expect(html).toContain("Need TSLAc?");
    expect(html).toContain(`to=8453-${TSLA.underlying}`);
    expect(html).toContain("0xb200...0cD0");
  });
  it("uses neutral words: no advice, no price, no promise", () => {
    const text = renderToStaticMarkup(<BuyStock stock={NVDA} mode="mainnet" />).replace(/<[^>]*>/g, " ");
    expect(text).not.toMatch(/best|cheap|recommend|guarantee|safe|invest|profit/i);
    expect(text).not.toContain("Aerodrome");
  });
  it("shows nothing for a stock with no pool or no stock", () => {
    expect(renderToStaticMarkup(<BuyStock stock={{ symbol: "XYZc", underlying: NVDA.underlying }} mode="mainnet" />)).toBe("");
    expect(renderToStaticMarkup(<BuyStock stock={undefined} mode="mainnet" />)).toBe("");
  });
  it("shows nothing on a copy of Base: a tester must never be sent to buy real tokens with real money", () => {
    expect(renderToStaticMarkup(<BuyStock stock={NVDA} mode="fork" />)).toBe("");
    expect(renderToStaticMarkup(<BuyStock stock={NVDA} />)).toBe("");
  });
  it("renders the exact link for each of the 8 stocks in mainnet mode, from the token address in the market list", () => {
    const fixture = readFileSync(path.join(import.meta.dirname, "..", "..", "..", "..", "contracts", "test", "pools", "PoolFork.sol"), "utf8");
    const list = [...fixture.matchAll(/return \("(\w+)", (0x[0-9a-fA-F]{40})\)/g)].map((m) => [m[1]!, m[2]!] as const);
    expect(list).toHaveLength(8);
    for (const [symbol, token] of list) {
      const html = renderToStaticMarkup(<BuyStock stock={{ symbol, underlying: token }} mode="mainnet" />);
      expect(html, symbol).toContain(`Need ${symbol}?`);
      expect(html, symbol).toContain(`href="https://app.aero.xyz/swap?from=8453-${USDC}&amp;to=8453-${token}"`);
      expect(html, symbol).toMatch(/target="_blank"[^>]*rel="noopener noreferrer"|rel="noopener noreferrer"[^>]*target="_blank"/);
    }
  });
});
