import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Receipt } from "@/lib/loanApi";
import { Receipts } from "../../Receipts";
import ReceiptPage from "./page";
import { LOOK_EVERY_MS, LOOK_TIMES, receiptLookText } from "../../ReceiptLooking";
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
    expect(out).toContain('aria-label="Rescue receipt"');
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
    expect(out).toContain("No real money moved, so Basescan doesn&#x27;t have it.");
  });
});

describe("ReceiptNotFound", () => {
  it("first says it is still looking, never that there is no receipt, and links back", async () => {
    const out = await html(<ReceiptNotFound address={address} history="complete" />);
    expect(out).toContain("We&#x27;re still looking for this receipt.");
    expect(out).not.toContain("We couldn&#x27;t find this receipt");
    expect(out).toContain(`href="/loan/${address}"`);
    expect(out).toContain("Back to your loan");
  });
  it("keeps looking for 60 s (20 refreshes, 3 s apart); then says none found ONLY when the history is complete", () => {
    expect(LOOK_EVERY_MS * LOOK_TIMES).toBe(60_000);
    expect(receiptLookText(0, "complete")).toContain("We're still looking");
    expect(receiptLookText(LOOK_TIMES - 1, "complete")).toContain("We're still looking");
    expect(receiptLookText(LOOK_TIMES, "complete")).toBe("We couldn't find this receipt for this loan.");
    const reading = receiptLookText(LOOK_TIMES, "reading");
    expect(reading).toBe("We're still loading this loan's history. Check again in a minute.");
    expect(reading).not.toContain("We couldn't find");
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
    expect(out).toContain('aria-label="Rescue receipt"');
  });
  it("keeps the back link when the API is down", async () => {
    apiState.result = { kind: "error", message: "The server is not reachable." };
    const out = await html(await ReceiptPage(params(receipt.txHash)));
    expect(out).toContain("The server is not reachable.");
    expect(out).toContain("Back to your loan");
  });
  it("an unknown transaction says it is still looking, whatever the history says (the receipt may be seconds away)", async () => {
    for (const history of ["reading", "complete"]) {
      apiState.result = { kind: "ok", view: { kind: "noLoan", address, mode: "fork", history, liquidation: null, protectCheck: { kind: "wouldSucceed" } } };
      const out = await html(await ReceiptPage(params("0x" + "cd".repeat(32))));
      expect(out).toContain("We&#x27;re still looking for this receipt.");
      expect(out).not.toContain("We couldn&#x27;t find this receipt");
    }
  });
});

describe("the receipt page of a protect that repaid the whole loan", () => {
  it("shows No debt after, never Aave's no-debt number", async () => {
    const out = await html(<ReceiptView address={address} receipt={{ ...receipt, healthFactor: "115792089237316195423570985008687907853269984665640564039457.58" }} mode="mainnet" />);
    expect(out).toContain("No debt");
    expect(out).not.toContain("115792089237316195423570985008687907853269984665640564039457");
  });
});
