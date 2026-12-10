import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
const { LoanEntry } = await import("./LoanEntry");

describe("the Your loan page with no wallet", () => {
  const html = renderToStaticMarkup(<LoanEntry />);
  it("asks for a wallet and has a Connect wallet button", () => {
    expect(html).toContain("Connect your wallet to see your loan");
    expect(html).toMatch(/<button[^>]*>Connect wallet<\/button>/);
  });
  it("links to the health page for a check without a wallet", () => {
    expect(html).toMatch(/<a [^>]*href="\/health"[^>]*>Check a loan without a wallet<\/a>/);
  });
  it("has no address field: it never guesses an address", () => {
    expect(html).not.toMatch(/<input|0x[0-9a-fA-F]{40}/);
  });
});
