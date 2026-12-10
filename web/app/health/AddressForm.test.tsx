import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AddressForm } from "./AddressForm";

describe("the address form", () => {
  const html = renderToStaticMarkup(<AddressForm />);
  it("says in one line what the page does, before the form", () => {
    expect(html).toContain("See how close any loan on Aave V4&#x27;s stock market on Base is to liquidation. No wallet needed.");
    expect(html.indexOf("See how close")).toBeLessThan(html.indexOf("<form"));
  });
  it("makes Check loan the main button", () => {
    expect(html).toMatch(/<button class="t-primary"[^>]*>Check loan<\/button>/);
  });
});
