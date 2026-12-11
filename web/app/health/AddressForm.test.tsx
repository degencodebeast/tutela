import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AddressForm } from "./AddressForm";

describe("the address form", () => {
  const html = renderToStaticMarkup(<AddressForm />);
  it("says in one line what the page does, before the form", () => {
    expect(html).toContain("See how close any loan on Aave V4&#x27;s stock market on Base is to liquidation. No wallet needed.");
    expect(html.indexOf("See how close")).toBeLessThan(html.indexOf("<form"));
  });
  it("asks for a wallet address, in the same words as the start page", () => {
    expect(html).toContain(">Wallet address</label>");
    expect(html).toContain("Paste any Base wallet address. We never list or rank loans.");
  });
  it("makes Check a loan the main button", () => {
    expect(html).toMatch(/<button class="t-primary"[^>]*>Check a loan<\/button>/);
  });
  it("shows each line of text once, and none of them in the form without text", () => {
    expect([...html.matchAll(/We never list or rank loans\./g)]).toHaveLength(1);
    expect(renderToStaticMarkup(<AddressForm bare />)).not.toContain("We never list or rank loans.");
  });
});
