import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
const { BorrowEntry } = await import("./BorrowEntry");

describe("the borrow entry", () => {
  const html = renderToStaticMarkup(<BorrowEntry feePercent="0.7" tipPercent="3" />);
  it("is a plate with the heading, the plain sentence and the page limit", () => {
    expect(html).toContain("t-plate");
    expect(html).toContain("<h1");
    expect(html).toContain("Borrow USDC against your stock.");
    expect(html).toContain("Deposit stock tokens into your Aave loan, then borrow USDC against them. This page will not let your health factor go under 1.40.");
  });
  it("lists the costs, with the fee and the tip from the numbers it is given and no rate before a wallet is connected", () => {
    expect(html).toContain("Aave borrow rate: shown after you connect.");
    expect(html).toContain("Tutela fee: 0.7% of each repay.");
    expect(html).toContain("Tip to whoever runs a protect: up to 3% of each repay.");
  });
  it("has one Connect wallet button and a real link to check a loan without a wallet", () => {
    expect([...html.matchAll(/>Connect wallet</g)]).toHaveLength(1);
    expect(html).toMatch(/<a [^>]*href="\/health"[^>]*>Check a loan without a wallet<\/a>/);
    expect(html).not.toContain('href="#"');
  });
});
