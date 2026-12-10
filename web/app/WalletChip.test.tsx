import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WalletChip } from "./WalletConnection";

describe("WalletChip", () => {
  it("shows the short address and keeps the full one in the title", () => {
    const out = renderToStaticMarkup(<WalletChip account="0x1234567890abcdef1234567890abcdef0000abcd" />);
    expect(out).toContain('data-testid="wallet-chip"');
    expect(out).toContain("0x1234...abcd");
    expect(out).toContain('title="0x1234567890abcdef1234567890abcdef0000abcd"');
  });
});
