import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LoanHeading } from "./LoanHeading";

describe("LoanHeading", () => {
  const a = "0x1234567890abcdef1234567890abcdef0000abcd";
  const out = renderToStaticMarkup(<LoanHeading address={a} />);
  it("shows the short address, with the full one in its title, as the borrow page does", () => {
    expect(out).toMatch(/<h1[^>]*>Loan <span class="mono" title="0x1234567890abcdef1234567890abcdef0000abcd">0x1234\.\.\.abcd<\/span><\/h1>/);
    expect(out).not.toContain("t-addr-long");
  });
  it("has a Copy button beside the heading", () => {
    expect(out).toContain('<div class="t-addr-head">');
    expect(out).toMatch(/<button type="button" class="t-copy" aria-label="Copy the address"[^>]*>Copy<\/button>/);
  });
});
