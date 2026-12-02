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
    kind: "paused",
    healthFactor: "2.01",
    healthFactorAtEstimate: "1.95",
    stocks: [
      { symbol: "NVDAc", aavePriceUsd: "1180.00", estimatePriceUsd: "1173.70", source: "perp", changePercent: "-3.5", held: true, ageSeconds: 125 },
      { symbol: "AAPLc", aavePriceUsd: "250.00", estimatePriceUsd: null, source: "none", changePercent: null, held: true, ageSeconds: null },
    ],
  },
};

describe("WeekendPanel", () => {
  it("shows both labels, each stock's frozen price and estimate, and the health factor at the estimate", async () => {
    const out = await html(<WeekendPanel result={closed} />);
    expect(out).toContain("The US market is closed. Aave&#x27;s stock prices are frozen.");
    expect(out).toContain("estimate from perps, not a stock trade");
    expect(out).toContain("the perp price lags on large moves");
    expect(out).toContain("$1,180.00");
    expect(out).toContain("$1,173.70 (−3.5%)");
    expect(out).toContain("no weekend estimate for this stock");
    expect(out).toContain("Health factor at the estimate");
    expect(out).toContain(">1.95<");
    expect(out).toContain("updated 2 min ago");
    expect(out).toContain("in your loan");
    expect(out).toContain('href="#margin-line"');
  });
  it("names the held stocks with no estimate, and does not name a stock the loan does not hold", async () => {
    if (closed.kind !== "ok" || closed.view.kind !== "paused") throw new Error("fixture");
    const unheld = { symbol: "TSLAc", aavePriceUsd: "400.00", estimatePriceUsd: null, source: "none" as const, changePercent: null, held: false, ageSeconds: null };
    const out = await html(<WeekendPanel result={{ kind: "ok", view: { ...closed.view, stocks: [...closed.view.stocks, unheld] } }} />);
    expect(out).toContain("No weekend estimate for AAPLc. The health factor at the estimate keeps its Aave price.");
    expect(out).not.toContain("No weekend estimate for AAPLc, TSLAc");
  });
  it("shows no health factor at the estimate when the server sends none", async () => {
    if (closed.kind !== "ok" || closed.view.kind !== "paused") throw new Error("fixture");
    const out = await html(<WeekendPanel result={{ kind: "ok", view: { ...closed.view, healthFactorAtEstimate: null } }} />);
    expect(out).not.toContain("Health factor at the estimate");
    expect(out).toContain("estimate from perps, not a stock trade");
  });
  it("says the stock prices are live, never frozen, and shows no estimate or label", async () => {
    const out = await html(<WeekendPanel result={{ kind: "ok", view: { kind: "live" } }} />);
    expect(out).toContain("Aave&#x27;s stock prices are live.");
    expect(out).not.toContain("frozen");
    expect(out).not.toContain("US market");
    expect(out).not.toContain("estimate from perps");
  });
  it("shows one plain line when the read failed, and nothing for an address with no loan", async () => {
    expect(await html(<WeekendPanel result={{ kind: "error", message: "The weekend line could not be read right now." }} />)).toContain(
      "The weekend line could not be read right now.",
    );
    expect(await html(<WeekendPanel result={{ kind: "ok", view: { kind: "none" } }} />)).toBe("");
  });
});
