import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Receipt } from "@/lib/loanApi";
import { Receipts } from "./Receipts";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const receipt: Receipt = {
  txHash: "0x" + "ab".repeat(32), blockNumber: 777, caller: "0x00000000000000000000000000000000000Ca11e", healthFactor: "1.23", healthFactorBefore: "1.09",
  borrower: "0x0000000000000000000000000000000000B0b002", stockReserveId: 5, stockSymbol: "NVDAc", stockDecimals: 8,
  repay: 439_640_000n, stockWithdrawn: 310_000_000n, stockSold: 299_540_000n, stockResupplied: 10_460_000n, usdcReceived: 448_870_000n,
  oraclePrice: 150_250_000_000_000_000_000n, twapPrice: 149_750_000_000_000_000_000n, floorPrice: 146_500_000_000_000_000_000n, fee: 440_000n, tip: 8_790_000n,
};

describe("Receipts", () => {
  it("keeps the first line and shows all fifteen fields", async () => {
    const out = await html(<Receipts receipts={[receipt]} history="complete" mode="fork" address={receipt.borrower} />);
    expect(out).toContain("Rescue receipt, run by");
    expect(out).toContain("health factor after");
    expect(out.match(/data-testid="receipt-field"/g)).toHaveLength(15);
    expect(out).toContain("2.9954 NVDAc");
  });
  it("leads with one plain line: what was sold, what was repaid, and the health factor before and after", async () => {
    const out = await html(<Receipts receipts={[receipt]} history="complete" mode="fork" address={receipt.borrower} />);
    expect(out).toContain("Sold 2.9954 NVDAc and repaid 439.64 USDC. Your health factor went from 1.09 to 1.23.");
    expect(out).toContain("<summary>Details</summary>");
    expect(out).toContain("<h2>Rescues</h2>");
    expect(out).toContain("Block 777");
    expect(out).toContain(`href="/loan/${receipt.borrower}/receipt/${receipt.txHash}"`);
  });
  it("links the transaction on Basescan on the real chain", async () => {
    const out = await html(<Receipts receipts={[receipt]} history="complete" mode="mainnet" address={receipt.borrower} />);
    expect(out).toContain(`href="https://basescan.org/tx/${receipt.txHash}"`);
    expect(out).not.toContain("only on the fork");
  });
  it("says a replay has no Basescan page, and links nothing", async () => {
    const out = await html(<Receipts receipts={[receipt]} history="complete" mode="fork" address={receipt.borrower} />);
    expect(out).not.toContain("basescan.org");
    expect(out).toContain("This was a test on a copy of Base. No real money moved, so Basescan doesn&#x27;t have it.");
  });
  it("says there are no receipts found for an empty list", async () => {
    expect(await html(<Receipts receipts={[]} history="complete" mode="fork" address={receipt.borrower} />)).toContain("No rescues yet.");
  });
  it("says it is still reading, and never says no receipts found, while the history is not complete", async () => {
    const out = await html(<Receipts receipts={[]} history="reading" mode="fork" address={receipt.borrower} />);
    expect(out).toContain("We&#x27;re loading this loan&#x27;s history. Rescues will show here.");
    expect(out).not.toContain("No rescues yet");
    expect(out).toContain('data-testid="history-reading"');
    expect(out).toContain(`href="/loan/${receipt.borrower}"`);
    expect(out).toContain("Check again");
  });
  it("shows a receipt that was found before the history is complete, with the reading note", async () => {
    const out = await html(<Receipts receipts={[receipt]} history="reading" mode="fork" address={receipt.borrower} />);
    expect(out).toContain("Rescue receipt, run by");
    expect(out).toContain("We&#x27;re still loading. More may appear.");
    expect(out).not.toContain("No rescues yet");
  });
  it("a complete history shows no reading note", async () => {
    expect(await html(<Receipts receipts={[receipt]} history="complete" mode="fork" address={receipt.borrower} />)).not.toContain("history-reading");
  });
});

describe("a protect that repaid the whole loan", () => {
  const repaid: Receipt = { ...receipt, healthFactorBefore: "1.31", healthFactor: "115792089237316195423570985008687907853269984665640564039457.58" };
  it("says the loan is fully repaid, and never prints Aave's no-debt number", async () => {
    const out = await html(<Receipts receipts={[repaid]} history="complete" mode="mainnet" address={repaid.borrower} />);
    expect(out).toContain("Your loan is fully repaid.");
    expect(out).toContain("health factor after No debt");
    expect(out).toMatch(/<dt>Health factor after<\/dt><dd>No debt<\/dd>/);
    expect(out).not.toContain("115792089237316195423570985008687907853269984665640564039457");
  });
});
