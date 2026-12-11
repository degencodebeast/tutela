import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WeekendPanel } from "./WeekendPanel";
import { WEEKEND_ERROR_TEXT, type WeekendResult } from "@/lib/weekendApi";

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
    guard: { canAct: true, stopsAt: "2026-12-06T02:00:00Z", resumesAt: "2026-12-07T01:00:00Z" },
    stocks: [
      { symbol: "NVDAc", aavePriceUsd: "1180.00", estimatePriceUsd: "1173.70", source: "perp", changePercent: "-3.5", held: true, ageSeconds: 125 },
      { symbol: "AAPLc", aavePriceUsd: "250.00", estimatePriceUsd: null, source: "none", changePercent: null, held: true, ageSeconds: null },
    ],
  },
};

describe("WeekendPanel", () => {
  it("shows both labels, each stock's paused price and estimate, and the health factor at the estimate", async () => {
    const out = await html(<WeekendPanel result={closed} />);
    expect(out).toContain("The US market is closed. Aave&#x27;s stock prices are paused.");
    expect(out).toContain("This estimate uses stock futures, not real stock trades.");
    expect(out).toContain("It can be slow when prices move fast.");
    expect(out).toContain("$1,180.00");
    expect(out).toContain("$1,173.70 (−3.5%)");
    expect(out).toContain("no weekend estimate for this stock");
    expect(out).toContain("Estimated health factor");
    expect(out).toContain("How far stocks can fall at Aave&#x27;s price");
    expect(out).toContain(">1.95<");
    expect(out).toContain("updated 2 min ago");
    expect(out).toContain("in your loan");
    expect(out).toContain('href="#margin-line"');
  });
  it("says the prices are fresh enough for the guard until the stop time, and names what else the guard needs", async () => {
    const out = await html(<WeekendPanel result={closed} />);
    expect(out).toContain("The guard can use Aave&#x27;s prices until Saturday 21:00 ET. After that, they&#x27;re too old.");
    expect(out).toContain("The guard must also be on, with enough limit left, and Aave must not have paused the stock.");
    expect(out).not.toContain("The guard can still act");
    expect(out).toContain("stock prices are paused");
  });
  it("says the guard cannot act until the reopen when the oldest price is over 25 hours old", async () => {
    if (closed.kind !== "ok" || closed.view.kind !== "paused") throw new Error("fixture");
    const guard = { canAct: false, stopsAt: "2026-12-06T02:00:00Z", resumesAt: "2026-12-07T01:00:00Z" };
    const out = await html(<WeekendPanel result={{ kind: "ok", view: { ...closed.view, guard } }} />);
    expect(out).toContain("The guard can&#x27;t step in until Sunday 20:00 ET.");
    expect(out).not.toContain("too old");
    expect(out).toContain("stock prices are paused");
  });
  it("shows no guard line when the server sends none", async () => {
    if (closed.kind !== "ok" || closed.view.kind !== "paused") throw new Error("fixture");
    const out = await html(<WeekendPanel result={{ kind: "ok", view: { ...closed.view, guard: null } }} />);
    expect(out).not.toContain("weekend-guard");
  });
  it("a perp row names no fallback source and shows minutes under 120 min", async () => {
    const out = await html(<WeekendPanel result={closed} />);
    expect(out).not.toContain("no weekend trades");
    expect(out).toContain("updated 2 min ago");
  });
  it("a Chainlink fallback row names its source and shows its age in hours at 17.5 h", async () => {
    if (closed.kind !== "ok" || closed.view.kind !== "paused") throw new Error("fixture");
    const fallback = { symbol: "TSLAc", aavePriceUsd: "400.00", estimatePriceUsd: "401.00", source: "chainlink" as const, changePercent: "0.3", held: false, ageSeconds: 63000 };
    const out = await html(<WeekendPanel result={{ kind: "ok", view: { ...closed.view, stocks: [fallback] } }} />);
    expect(out).toContain("Aave&#x27;s last price, no weekend trades");
    expect(out).toContain("updated 17 h ago");
    expect(out).not.toContain("1050 min");
  });
  it("a fallback row stays in minutes at 120 min and shows hours above", async () => {
    if (closed.kind !== "ok" || closed.view.kind !== "paused") throw new Error("fixture");
    const paused = closed.view;
    const at = (ageSeconds: number) => ({ symbol: "TSLAc", aavePriceUsd: "400.00", estimatePriceUsd: "401.00", source: "chainlink" as const, changePercent: "0.3", held: false, ageSeconds });
    const render = (ageSeconds: number) => html(<WeekendPanel result={{ kind: "ok", view: { ...paused, stocks: [at(ageSeconds)] } }} />);
    expect(await render(120 * 60)).toContain("updated 120 min ago");
    expect(await render(121 * 60)).toContain("updated 2 h ago");
  });
  it("a row past the feed age keeps the words no weekend estimate and no source label", async () => {
    const out = await html(<WeekendPanel result={closed} />);
    expect(out).toContain("no weekend estimate for this stock");
  });
  it("names the held stocks with no estimate, and does not name a stock the loan does not hold", async () => {
    if (closed.kind !== "ok" || closed.view.kind !== "paused") throw new Error("fixture");
    const unheld = { symbol: "TSLAc", aavePriceUsd: "400.00", estimatePriceUsd: null, source: "none" as const, changePercent: null, held: false, ageSeconds: null };
    const out = await html(<WeekendPanel result={{ kind: "ok", view: { ...closed.view, stocks: [...closed.view.stocks, unheld] } }} />);
    expect(out).toContain("There&#x27;s no weekend estimate for AAPLc, so we used Aave&#x27;s price.");
    expect(out).not.toContain("estimate for AAPLc, TSLAc");
  });
  it("shows no health factor at the estimate when the server sends none", async () => {
    if (closed.kind !== "ok" || closed.view.kind !== "paused") throw new Error("fixture");
    const out = await html(<WeekendPanel result={{ kind: "ok", view: { ...closed.view, healthFactorAtEstimate: null } }} />);
    expect(out).not.toContain("Estimated health factor");
    expect(out).toContain("This estimate uses stock futures, not real stock trades.");
  });
  it("says the stock prices are live, never paused, and shows no estimate or label", async () => {
    const out = await html(<WeekendPanel result={{ kind: "ok", view: { kind: "live" } }} />);
    expect(out).toContain("Aave&#x27;s stock prices are live.");
    expect(out).not.toContain("paused");
    expect(out).not.toContain("frozen");
    expect(out).not.toContain("US market");
    expect(out).not.toContain("stock futures");
  });
  it("says plainly when there are no market hours for the date", async () => {
    expect(await html(<WeekendPanel result={{ kind: "ok", view: { kind: "noCalendar" } }} />)).toContain("We don&#x27;t have market hours for this date.");
  });
  it("the failed read says to try again in a minute", () => {
    expect(WEEKEND_ERROR_TEXT).toBe("We couldn't load weekend prices. Try again in a minute.");
  });
  it("shows one plain line when the read failed, and nothing for an address with no loan", async () => {
    expect(await html(<WeekendPanel result={{ kind: "error", message: "The weekend line could not be read right now." }} />)).toContain(
      "The weekend line could not be read right now.",
    );
    expect(await html(<WeekendPanel result={{ kind: "ok", view: { kind: "none" } }} />)).toBe("");
  });
});
