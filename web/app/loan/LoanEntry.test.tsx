import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
// The site's wallet as the page sees it once it is known: no wallet.
const site = vi.hoisted(() => ({ snap: { ready: true, account: null as string | null, chainId: null, connecting: false, error: null, setup: true, wallets: [], picking: false } }));
vi.mock("../useSiteWallet", () => ({ useSiteWallet: () => ({ snap: site.snap, store: null }) }));
const { LoanEntry } = await import("./LoanEntry");

describe("the Your loan page with no wallet", () => {
  const html = renderToStaticMarkup(<LoanEntry />);
  it("asks for a wallet and has a Connect wallet button", () => {
    expect(html).toContain("Connect your wallet to see your loan");
    expect(html).toMatch(/<button[^>]*>Connect wallet<\/button>/);
  });
  it("says which loan opens, and that any loan can be checked without connecting", () => {
    expect(html).toContain("We&#x27;ll open the loan for the wallet you connect. You can also check any loan without connecting.");
  });
  it("links to the health page for a check without a wallet", () => {
    expect(html).toMatch(/<a [^>]*href="\/health"[^>]*>Check a loan without a wallet<\/a>/);
  });
  it("has no address field: it never guesses an address", () => {
    expect(html).not.toMatch(/<input|0x[0-9a-fA-F]{40}/);
  });
  it("shows only the neutral checking state while the wallet is not known yet", () => {
    site.snap = { ...site.snap, ready: false };
    const checking = renderToStaticMarkup(<LoanEntry />);
    site.snap = { ...site.snap, ready: true };
    expect(checking).toContain("Checking your wallet");
    expect(checking).not.toMatch(/Connect wallet|Connect your wallet/);
  });
  it("with a wallet connected here, says it is opening the loan and never shows the connect step", () => {
    site.snap = { ...site.snap, ready: true, account: "0x00000000000000000000000000000000000A0101" };
    const opening = renderToStaticMarkup(<LoanEntry />);
    site.snap = { ...site.snap, account: null };
    expect(opening).toContain("Opening your loan");
    expect(opening).not.toMatch(/Connect wallet|Connect your wallet/);
  });
});
