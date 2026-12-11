import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
// The site's wallet as the page sees it once it is known: no wallet.
const site = vi.hoisted(() => ({ snap: { ready: true, account: null as string | null, chainId: null, connecting: false, error: null, setup: true, wallets: [], picking: false } }));
vi.mock("../useSiteWallet", () => ({ useSiteWallet: () => ({ snap: site.snap, store: null }) }));
const { BorrowEntry } = await import("./BorrowEntry");

describe("the borrow entry", () => {
  const html = renderToStaticMarkup(<BorrowEntry feePercent="0.7" tipPercent="3" />);
  it("is a plate with the heading, the plain sentence and the page limit", () => {
    expect(html).toContain("t-plate");
    expect(html).toContain("<h1");
    expect(html).toContain("Borrow USDC against your stock.");
    expect(html).toContain("Deposit stock tokens, then borrow USDC against them. This site won&#x27;t let a borrow take your health factor below 1.40.");
  });
  it("lists the costs, with the fee and the tip from the numbers it is given and no rate before a wallet is connected", () => {
    expect(html).toContain("Aave&#x27;s borrow rate: connect to see it");
    expect(html).toMatch(/Only if the guard steps in<\/[a-z0-9]+><ul[^>]*><li>Tutela fee: 0.7% of the amount repaid<\/li><li>Tip to whoever runs the rescue: up to 3% of the amount repaid<\/li><\/ul>/);
  });
  it("lists the eight stocks the market has, from the same list as the region page", () => {
    const list = html.slice(html.indexOf('aria-label="Stock tokens"'));
    for (const sym of ["AAPLc", "AMZNc", "GOOGLc", "METAc", "MSFTc", "NVDAc", "TSLAc", "SPCXc"]) expect(list).toContain(sym);
    expect([...list.slice(0, list.indexOf("</ul>")).matchAll(/<li/g)]).toHaveLength(8);
  });
  it("puts the costs in a column of their own, next to the text, where the width allows", () => {
    expect(html).toContain("t-entry-costs");
    expect(html).toContain("t-entry-main");
  });
  it("has one Connect wallet button and a real link to check a loan without a wallet", () => {
    expect([...html.matchAll(/>Connect wallet</g)]).toHaveLength(1);
    expect(html).toMatch(/<a [^>]*href="\/health"[^>]*>Check a loan without a wallet<\/a>/);
    expect(html).not.toContain('href="#"');
  });
  it("shows only the neutral checking state while the wallet is not known yet", () => {
    site.snap = { ...site.snap, ready: false };
    const checking = renderToStaticMarkup(<BorrowEntry feePercent="0.7" tipPercent="3" />);
    site.snap = { ...site.snap, ready: true };
    expect(checking).toContain("Checking your wallet");
    expect(checking).not.toMatch(/Connect wallet|Borrow USDC against your stock/);
  });
  it("with a wallet connected here, says it is opening the borrow page and shows no intro plate and no in-page wallet buttons", () => {
    site.snap = { ...site.snap, ready: true, account: "0x00000000000000000000000000000000000A0101" };
    const opening = renderToStaticMarkup(<BorrowEntry feePercent="0.7" tipPercent="3" />);
    site.snap = { ...site.snap, account: null };
    expect(opening).toContain("Opening the borrow page");
    expect(opening).not.toMatch(/Connect wallet|Borrow USDC against your stock|Borrow with this wallet|Change wallet|Disconnect/);
  });
});
