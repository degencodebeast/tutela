import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BuyStock } from "./BuyStock";

const NVDA = { symbol: "NVDAc", underlying: "0xb20000000000000000000078ee7ce2fE4908108C" };
const TSLA = { symbol: "TSLAc", underlying: "0xb2000000000000000000001e800a7f5189430cD0" };
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

describe("BuyStock", () => {
  it("shows 'Need NVDAc? Buy it on Aero' as a new-tab link, with the short token address and a Copy button beside it", () => {
    const html = renderToStaticMarkup(<BuyStock stock={NVDA} />);
    expect(html).toContain("Need NVDAc?");
    expect(html).toMatch(new RegExp(`<a [^>]*href="https://app\\.aero\\.xyz/swap\\?from=8453-${USDC}&amp;to=8453-${NVDA.underlying}"[^>]*>Buy it on Aero</a>`));
    expect(html).toMatch(/target="_blank"/);
    expect(html).toMatch(/rel="noopener noreferrer"/);
    expect(html).toContain("0xb200...108C");
    expect(html).toContain(">Copy<");
  });
  it("follows the selected stock", () => {
    const html = renderToStaticMarkup(<BuyStock stock={TSLA} />);
    expect(html).toContain("Need TSLAc?");
    expect(html).toContain(`to=8453-${TSLA.underlying}`);
    expect(html).toContain("0xb200...0cD0");
  });
  it("uses neutral words: no advice, no price, no promise", () => {
    const text = renderToStaticMarkup(<BuyStock stock={NVDA} />).replace(/<[^>]*>/g, " ");
    expect(text).not.toMatch(/best|cheap|recommend|guarantee|safe|invest|profit/i);
    expect(text).not.toContain("Aerodrome");
  });
  it("shows nothing for a stock with no pool or no stock", () => {
    expect(renderToStaticMarkup(<BuyStock stock={{ symbol: "XYZc", underlying: NVDA.underlying }} />)).toBe("");
    expect(renderToStaticMarkup(<BuyStock stock={undefined} />)).toBe("");
  });
});
