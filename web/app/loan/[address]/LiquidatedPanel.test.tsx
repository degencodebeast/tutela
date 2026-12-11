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
  debtRepaid: 807_230_000n, collateralSeized: 784_500_000n, restoredPremiumRay: 3_500_000n * 10n ** 27n,
};

describe("LiquidatedPanel", () => {
  it("says the loan was liquidated, with the transaction, the debt repaid and the stock seized", async () => {
    const out = await html(<LiquidatedPanel liquidation={liquidation} mode="fork" />);
    expect(out).toContain('data-testid="liquidated"');
    expect(out).toContain("Liquidated");
    expect(out).toContain(liquidation.txHash);
    expect(out).toContain("810.73 USDC");
    expect(out).toContain("7.845 NVDAc");
    expect(out).not.toContain("Replay on a copy of Base");
  });
  it("adds the premium debt the call restored to the debt repaid, rounded up", async () => {
    const out = await html(<LiquidatedPanel liquidation={{ ...liquidation, restoredPremiumRay: 3_500_000n * 10n ** 27n + 1n }} mode="fork" />);
    expect(out).toContain("810.730001 USDC");
  });
  it("from a server that does not send the premium says so, never a total", async () => {
    const out = await html(<LiquidatedPanel liquidation={{ ...liquidation, restoredPremiumRay: null }} mode="fork" />);
    expect(out).toContain("at least");
    expect(out).toContain("807.23 USDC");
    expect(out).toContain("The real amount may be higher, because we couldn&#x27;t load part of it.");
  });
  it("does not claim that this liquidation is why there is no debt now", async () => {
    const out = await html(<LiquidatedPanel liquidation={liquidation} mode="fork" />);
    expect(out).toContain("We can&#x27;t tell if this is why the loan has no debt.");
    expect(await html(<LiquidatedPanel liquidation={liquidation} mode="fork" earlier />)).not.toContain("can&#x27;t tell");
  });
  it("links Basescan on the real chain", async () => {
    const out = await html(<LiquidatedPanel liquidation={liquidation} mode="mainnet" />);
    expect(out).toContain(`https://basescan.org/tx/${liquidation.txHash}`);
  });
  it("for a loan that has debt again calls it earlier history", async () => {
    const out = await html(<LiquidatedPanel liquidation={liquidation} mode="fork" earlier />);
    expect(out).toContain("Liquidated earlier");
    expect(out).toContain("Block 888. Transaction ");
  });
});
