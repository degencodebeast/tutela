import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BuyStock } from "./BuyStock";

const TOKEN = "0xF668e21993f0ACd7ab00BB1cFbAeD0df28A3C8EC";
const stock = { symbol: "NVDAc", underlying: TOKEN };
const TEMPLATE = "https://example.test/swap?token={token}";

describe("BuyStock", () => {
  it("shows 'Need NVDAc? Buy it on Aerodrome' as a new-tab link that follows the selected stock", () => {
    const html = renderToStaticMarkup(<BuyStock stock={stock} urlTemplate={TEMPLATE} />);
    expect(html).toContain("Need NVDAc?");
    expect(html).toMatch(/<a [^>]*href="https:\/\/example\.test\/swap\?token=0xF668e21993f0ACd7ab00BB1cFbAeD0df28A3C8EC"[^>]*>Buy it on Aerodrome<\/a>/);
    expect(html).toMatch(/target="_blank"/);
    expect(html).toMatch(/rel="noopener noreferrer"/);
    const other = renderToStaticMarkup(<BuyStock stock={{ symbol: "TSLAc", underlying: "0x7A33000372f3F028f074182CCb9d16cBEEfBF920" }} urlTemplate={TEMPLATE} />);
    expect(other).toContain("Need TSLAc?");
    expect(other).toContain("token=0x7A33000372f3F028f074182CCb9d16cBEEfBF920");
  });
  it("while the link format is not set, shows the short token address and a Copy button, and no link", () => {
    const html = renderToStaticMarkup(<BuyStock stock={stock} urlTemplate={null} />);
    expect(html).toContain("0xF668...C8EC");
    expect(html).toContain(">Copy<");
    expect(html).not.toContain("<a ");
  });
  it("uses neutral words: no advice, no price, no promise", () => {
    const html = renderToStaticMarkup(<BuyStock stock={stock} urlTemplate={TEMPLATE} />).replace(/<[^>]*>/g, " ");
    expect(html).not.toMatch(/best|cheap|recommend|guarantee|safe|invest|profit/i);
  });
  it("shows nothing for a stock with no Aerodrome pool or no stock", () => {
    expect(renderToStaticMarkup(<BuyStock stock={{ symbol: "XYZc", underlying: TOKEN }} urlTemplate={TEMPLATE} />)).toBe("");
    expect(renderToStaticMarkup(<BuyStock stock={undefined} urlTemplate={TEMPLATE} />)).toBe("");
  });
});
