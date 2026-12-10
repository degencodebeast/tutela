import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LoanHeading } from "./LoanHeading";

describe("LoanHeading", () => {
  it("carries the full address and a short one for the phone", () => {
    const a = "0x1234567890abcdef1234567890abcdef0000abcd";
    const out = renderToStaticMarkup(<LoanHeading address={a} />);
    expect(out).toContain(`mono t-addr-long">${a}<`);
    expect(out).toContain('mono t-addr-short">0x1234...abcd<');
  });
});
