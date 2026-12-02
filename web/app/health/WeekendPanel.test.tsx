import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WeekendPanel } from "./WeekendPanel";
import type { WeekendResult } from "@/lib/weekendApi";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const closed: WeekendResult = {
  kind: "ok",
  view: {
    kind: "closed",
    healthFactor: "2.01",
    healthFactorAtEstimate: "1.95",
    stocks: [
      { symbol: "NVDAc", aavePriceUsd: "1180.00", estimatePriceUsd: "1173.70", source: "perp", changePercent: "-3.5" },
      { symbol: "AAPLc", aavePriceUsd: "250.00", estimatePriceUsd: null, source: "none", changePercent: null },
    ],
  },
};

describe("WeekendPanel", () => {
  it("shows both labels, each stock's frozen price and estimate, and the health factor at the estimate", async () => {
    const out = await html(<WeekendPanel result={closed} />);
    expect(out).toContain("estimate from perps, not a stock trade");
    expect(out).toContain("the perp price lags on large moves");
    expect(out).toContain("$1,180.00");
    expect(out).toContain("$1,173.70 (−3.5%)");
    expect(out).toContain("no weekend estimate for this stock");
    expect(out).toContain("Health factor at the estimate");
    expect(out).toContain(">1.95<");
  });
  it("shows no health factor at the estimate when a stock has none", async () => {
    if (closed.kind !== "ok" || closed.view.kind !== "closed") throw new Error("fixture");
    const out = await html(<WeekendPanel result={{ kind: "ok", view: { ...closed.view, healthFactorAtEstimate: null } }} />);
    expect(out).not.toContain("Health factor at the estimate");
    expect(out).toContain("estimate from perps, not a stock trade");
  });
  it("says the market is open and shows no estimate or label", async () => {
    const out = await html(<WeekendPanel result={{ kind: "ok", view: { kind: "open" } }} />);
    expect(out).toContain("The US market is open. Aave prices are live.");
    expect(out).not.toContain("estimate from perps");
  });
  it("shows one plain line when the read failed, and nothing for an address with no loan", async () => {
    expect(await html(<WeekendPanel result={{ kind: "error", message: "The weekend line could not be read right now." }} />)).toContain(
      "The weekend line could not be read right now.",
    );
    expect(await html(<WeekendPanel result={{ kind: "ok", view: { kind: "none" } }} />)).toBe("");
  });
});
