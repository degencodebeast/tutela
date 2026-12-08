import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Liquidation } from "@/lib/loanApi";
import { LiquidatedPanel } from "./LiquidatedPanel";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const liquidation: Liquidation = {
  txHash: `0x${"ab".repeat(32)}`, blockNumber: 888, liquidator: "0x2222222222222222222222222222222222222222", stockSymbol: "NVDAc", stockDecimals: 8,
  debtRepaid: 807_230_000n, collateralSeized: 784_500_000n,
};

describe("LiquidatedPanel", () => {
  it("says the loan was liquidated, with the transaction, the debt repaid and the stock seized", async () => {
    const out = await html(<LiquidatedPanel liquidation={liquidation} mode="fork" />);
    expect(out).toContain('data-testid="liquidated"');
    expect(out).toContain("Liquidated");
    expect(out).toContain(liquidation.txHash);
    expect(out).toContain("807.23 USDC");
    expect(out).toContain("7.845 NVDAc");
    expect(out).toContain("Replay on a copy of Base");
  });
  it("on the real chain has no fork tag and links Basescan", async () => {
    const out = await html(<LiquidatedPanel liquidation={liquidation} mode="mainnet" />);
    expect(out).not.toContain("Replay on a copy of Base");
    expect(out).toContain(`https://basescan.org/tx/${liquidation.txHash}`);
  });
  it("for a loan that has debt again calls it earlier history", async () => {
    const out = await html(<LiquidatedPanel liquidation={liquidation} mode="fork" earlier />);
    expect(out).toContain("Liquidated earlier");
    expect(out).toContain("block 888");
  });
});
