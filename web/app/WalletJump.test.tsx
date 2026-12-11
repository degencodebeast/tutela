import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// next/link stands in as a marked anchor: a plain <a> would reload the page and lose the tab's own waiting state.
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: unknown }) => <a data-client-link="" href={href}>{children as string}</a> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
const { Opening } = await import("./WalletJump");

describe("the late link of an Opening state", () => {
  it("is a plain link by default, so a stuck client jump on /loan or /borrow is escaped with a full page load", () => {
    const out = renderToStaticMarkup(<Opening testId="loan-opening" text="Opening your loan" href="/loan/0xabc" link="Open your loan" late />);
    expect(out).toContain('<a href="/loan/0xabc">Open your loan</a>');
    expect(out).not.toContain("data-client-link");
  });
  it("is a client navigation when asked, so the loan page after a borrow keeps its own Opening state instead of the server's first answer", () => {
    const out = renderToStaticMarkup(<Opening testId="loan-opening" text="Opening your loan" href="/loan/0xabc" link="Open your loan" late client />);
    expect(out).toContain('<a data-client-link="" href="/loan/0xabc">Open your loan</a>');
  });
});
