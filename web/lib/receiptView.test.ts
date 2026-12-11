import { describe, expect, it } from "vitest";
import type { Receipt } from "./loanApi";
import { amountText, basescanTxUrl, receiptRows } from "./receiptView";

// Every field has its own value, so a swap between two fields fails.
const receipt: Receipt = {
  txHash: "0x" + "ab".repeat(32),
  blockNumber: 777,
  caller: "0x00000000000000000000000000000000000Ca11e",
  healthFactor: "1.23",
  healthFactorBefore: "1.09",
  borrower: "0x0000000000000000000000000000000000B0b002",
  stockReserveId: 5,
  stockSymbol: "NVDAc",
  stockDecimals: 8,
  repay: 439_640_000n,
  stockWithdrawn: 310_000_000n,
  stockSold: 299_540_000n,
  stockResupplied: 10_460_000n,
  usdcReceived: 448_870_000n,
  oraclePrice: 150_250_000_000_000_000_000n,
  twapPrice: 149_750_000_000_000_000_000n,
  floorPrice: 146_500_000_000_000_000_000n,
  fee: 440_000n,
  tip: 8_790_000n,
};

describe("receiptRows", () => {
  const rows = Object.fromEntries(receiptRows(receipt).map((r) => [r.label, r.value]));
  it("shows every field of the guard's receipt, each with its own value", () => {
    expect(rows).toEqual({
      Borrower: "0x0000000000000000000000000000000000B0b002",
      Stock: "NVDAc",
      Repaid: "439.64 USDC",
      "Stock taken from the loan": "3.10 NVDAc",
      "Stock sold": "2.9954 NVDAc",
      "Stock put back": "0.1046 NVDAc",
      "USDC from the sale": "448.87 USDC",
      "Aave price": "150.25 USDC per NVDAc",
      "Average pool price": "149.75 USDC per NVDAc",
      "Minimum sale price": "146.50 USDC per NVDAc",
      Fee: "0.44 USDC",
      Tip: "8.79 USDC",
      "Health factor before": "1.09",
      "Health factor after": "1.23",
      "Run by": "0x00000000000000000000000000000000000Ca11e",
    });
  });
  it("has fifteen rows, one per field of spec 4.4", () => {
    expect(receiptRows(receipt)).toHaveLength(15);
  });
  it("after a refused resupply (nothing resupplied), shows the unsold rest as sent to the borrower's wallet", () => {
    const fallback = receiptRows({ ...receipt, stockResupplied: 0n });
    expect(fallback).toHaveLength(16);
    const at = fallback.findIndex((r) => r.label === "Stock put back");
    expect(fallback[at]).toEqual({ label: "Stock put back", value: "0.00 NVDAc" });
    expect(fallback[at + 1]).toEqual({ label: "Unsold stock sent to the borrower's wallet", value: "0.1046 NVDAc" });
  });
  it("after a donation (stock a stranger sent to the guard is resupplied too), shows no wallet row and nothing negative", () => {
    // Resupplied is above withdrawn - sold: the guard supplied its whole balance, the donation included.
    const donated = receiptRows({ ...receipt, stockResupplied: 12_460_000n });
    expect(donated).toHaveLength(15);
    expect(donated.some((r) => r.label.includes("wallet") || r.value.includes("-"))).toBe(false);
  });
  it("shows no wallet row when the whole slice was sold", () => {
    expect(receiptRows({ ...receipt, stockSold: 310_000_000n, stockResupplied: 0n })).toHaveLength(15);
  });
});

describe("amountText", () => {
  it("cuts and never rounds up, groups thousands and keeps two decimals", () => {
    expect(amountText(1_234_567_899n, 6, 6)).toBe("1,234.567899");
    expect(amountText(1_999_999n, 6, 2)).toBe("1.99");
    expect(amountText(5_000_000n, 6, 6)).toBe("5.00");
    expect(amountText(0n, 8, 6)).toBe("0.00");
  });
});

describe("basescanTxUrl", () => {
  it("links the transaction on Basescan for the real chain only", () => {
    expect(basescanTxUrl("mainnet", receipt.txHash)).toBe(`https://basescan.org/tx/${receipt.txHash}`);
    expect(basescanTxUrl("fork", receipt.txHash)).toBeNull();
    expect(basescanTxUrl("", receipt.txHash)).toBeNull();
  });
  it("never links a malformed hash", () => {
    expect(basescanTxUrl("mainnet", "0xabc")).toBeNull();
    expect(basescanTxUrl("mainnet", receipt.txHash + "/../x")).toBeNull();
  });
});
