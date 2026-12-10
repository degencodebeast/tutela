import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Receipt } from "@/lib/loanApi";
import { Receipts } from "../../Receipts";
import ReceiptPage from "./page";
import { ReceiptNotFound, ReceiptView, findReceipt, isTxHash } from "./ReceiptView";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

vi.mock("next/navigation", async (orig) => ({ ...(await orig<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {} }) }));
const apiState = vi.hoisted(() => ({ result: null as unknown }));
vi.mock("@/lib/loanApi", async (orig) => ({ ...(await orig<typeof import("@/lib/loanApi")>()), fetchLoan: async () => apiState.result }));

const address = "0x0000000000000000000000000000000000B0b002";
const receipt: Receipt = {
  txHash: "0x" + "ab".repeat(32), blockNumber: 777, caller: "0x00000000000000000000000000000000000Ca11e", healthFactor: "1.23", healthFactorBefore: "1.09",
  borrower: address, stockReserveId: 5, stockSymbol: "NVDAc", stockDecimals: 8,
  repay: 439_640_000n, stockWithdrawn: 310_000_000n, stockSold: 299_540_000n, stockResupplied: 10_460_000n, usdcReceived: 448_870_000n,
  oraclePrice: 150_250_000_000_000_000_000n, twapPrice: 149_750_000_000_000_000_000n, floorPrice: 146_500_000_000_000_000_000n, fee: 440_000n, tip: 8_790_000n,
};

describe("ReceiptView", () => {
  it("shows the receipt card with every row and the health factor before and after", async () => {
    const out = await html(<ReceiptView address={address} receipt={receipt} mode="mainnet" />);
    expect(out).toContain('aria-label="Protect receipt"');
    expect(out.match(/data-testid="receipt-field"/g)).toHaveLength(15);
    expect(out).toContain("2.9954 NVDAc");
    expect(out).toContain("1.09");
    expect(out).toContain("1.23");
  });
  it("links back to the loan and to Basescan on the real chain", async () => {
    const out = await html(<ReceiptView address={address} receipt={receipt} mode="mainnet" />);
    expect(out).toContain(`href="/loan/${address}"`);
    expect(out).toContain("Back to your loan");
    expect(out).toContain(`href="https://basescan.org/tx/${receipt.txHash}"`);
    expect(out).not.toContain("replay on a copy of Base");
  });
  it("labels a replay and links nothing to Basescan", async () => {
    const out = await html(<ReceiptView address={address} receipt={receipt} mode="fork" />);
    expect(out).toContain("replay on a copy of Base");
    expect(out).not.toContain("basescan.org");
    expect(out).toContain("no Basescan page");
  });
});

describe("ReceiptNotFound", () => {
  it("says the receipt is unknown in plain words and links back", async () => {
    const out = await html(<ReceiptNotFound address={address} history="complete" />);
    expect(out).toContain("No receipt found with this transaction for this loan.");
    expect(out).toContain(`href="/loan/${address}"`);
    expect(out).toContain("Back to your loan");
  });
});

describe("ReceiptNotFound while the history is still being read", () => {
  it("says it is still reading, never that there is no receipt", async () => {
    const out = await html(<ReceiptNotFound address={address} history="reading" />);
    expect(out).toContain("Still reading past activity.");
    expect(out).not.toContain("No receipt found with this transaction");
    expect(out).toContain("Back to your loan");
  });
});

describe("findReceipt and isTxHash", () => {
  it("finds a receipt by hash without regard to letter case", () => {
    expect(findReceipt([receipt], receipt.txHash.toUpperCase().replace("0X", "0x"))).toBe(receipt);
    expect(findReceipt([receipt], "0x" + "cd".repeat(32))).toBeNull();
  });
  it("accepts only a 32 byte hex hash", () => {
    expect(isTxHash(receipt.txHash)).toBe(true);
    expect(isTxHash("0x1234")).toBe(false);
    expect(isTxHash("nonsense")).toBe(false);
  });
});

describe("Receipts list", () => {
  it("links each receipt to its page", async () => {
    const out = await html(<Receipts receipts={[receipt]} history="complete" mode="fork" address={address} />);
    expect(out).toContain(`href="/loan/${address}/receipt/${receipt.txHash}"`);
    expect(out).toContain("Open receipt");
  });
});

describe("the receipt route", () => {
  const params = (tx: string) => ({ params: Promise.resolve({ address, tx }) });
  it("shows the fork label in fork mode", async () => {
    apiState.result = { kind: "ok", view: { kind: "loan", address, mode: "fork", healthFactor: "1.23", receipts: [receipt], history: "complete", liquidation: null, protectCheck: { kind: "wouldSucceed" } } };
    const out = await html(await ReceiptPage(params(receipt.txHash)));
    expect(out).toMatch(/role="note"[^>]*>Replay on a copy of Base</);
    expect(out).toContain('aria-label="Protect receipt"');
  });
  it("keeps the back link when the API is down", async () => {
    apiState.result = { kind: "error", message: "The server is not reachable." };
    const out = await html(await ReceiptPage(params(receipt.txHash)));
    expect(out).toContain("The server is not reachable.");
    expect(out).toContain("Back to your loan");
  });
  it("an unknown transaction while the history is still being read is 'still reading', not 'no receipt'", async () => {
    apiState.result = { kind: "ok", view: { kind: "noLoan", address, mode: "fork", history: "reading", liquidation: null, protectCheck: { kind: "wouldSucceed" } } };
    const out = await html(await ReceiptPage(params("0x" + "cd".repeat(32))));
    expect(out).toContain("Still reading past activity.");
    expect(out).not.toContain("No receipt found with this transaction");
  });
  it("an unknown transaction after the history is complete is 'no receipt'", async () => {
    apiState.result = { kind: "ok", view: { kind: "noLoan", address, mode: "fork", history: "complete", liquidation: null, protectCheck: { kind: "wouldSucceed" } } };
    const out = await html(await ReceiptPage(params("0x" + "cd".repeat(32))));
    expect(out).toContain("No receipt found with this transaction for this loan.");
  });
});
