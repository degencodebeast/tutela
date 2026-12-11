import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AddressForm } from "./AddressForm";

describe("the address form", () => {
  const html = renderToStaticMarkup(<AddressForm />);
  it("says in one line what the page does, before the form", () => {
    expect(html).toContain("Paste a wallet address to see how close its stock loan is to liquidation. You don&#x27;t need to connect a wallet.");
    expect(html.indexOf("Paste a wallet address")).toBeLessThan(html.indexOf("<form"));
  });
  it("asks for a wallet address, in the same words as the start page", () => {
    expect(html).toContain(">Wallet address</label>");
    expect(html).toContain("Works with any Base wallet. We never list or rank loans.");
  });
  it("makes Check a loan the main button", () => {
    expect(html).toMatch(/<button class="t-primary"[^>]*>Check a loan<\/button>/);
  });
  it("shows each line of text once, and none of them in the form without text", () => {
    expect([...html.matchAll(/We never list or rank loans\./g)]).toHaveLength(1);
    expect(renderToStaticMarkup(<AddressForm bare />)).not.toContain("We never list or rank loans.");
  });
});
