import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PauseWarning } from "./PauseWarning";
import type { WeekendWarning } from "@/lib/weekendWarning";

async function html(node: React.ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const warning: WeekendWarning = {
  paused: false,
  asOf: "2026-12-04T20:00:00Z",
  pauseStart: "2026-12-05T01:00:00Z",
  pauseEnd: "2026-12-07T01:00:00Z",
  healthFactorNow: "1.14",
  healthFactorAtEstimate: null,
  stress: { percent: "12.5", window: "test window", healthFactorStressed: "1.19" },
};
const rule = { active: true, trigger: "1.12", target: "1.30", stockReserveId: 1, stockSymbol: "NVDAc" };
const bounds = { minTrigger: 112, maxTrigger: 135, minTargetGap: 5, maxTarget: 160 };

describe("PauseWarning", () => {
  it("states the estimate and the trigger and offers the button", async () => {
    const out = await html(<PauseWarning warning={warning} rule={rule} bounds={bounds} walletReady formOpen={false} onRaise={() => {}} />);
    expect(out).toContain("your health factor would be 1.19.");
    expect(out).toContain("your trigger is 1.12.");
    expect(out).toContain("a liquidator could act before the guard");
    expect(out.match(/<p>/g)?.length).toBe(3);
    expect(out).toContain("Raise my trigger");
    expect(out).not.toMatch(/disabled/);
    expect(out).not.toMatch(/safe|guarantee|insur/i);
  });
  it("shows the button off when the wallet cannot sign, and while the form is open", async () => {
    const off = await html(<PauseWarning warning={warning} rule={rule} bounds={bounds} walletReady={false} formOpen={false} onRaise={() => {}} />);
    expect(off).toMatch(/<button[^>]*disabled/);
    const open = await html(<PauseWarning warning={warning} rule={rule} bounds={bounds} walletReady formOpen onRaise={() => {}} />);
    expect(open).toMatch(/<button[^>]*disabled/);
  });
  it("shows no button when the new trigger would not be above the current one", async () => {
    const out = await html(<PauseWarning warning={warning} rule={{ ...rule, trigger: "1.35" }} bounds={bounds} walletReady formOpen={false} onRaise={() => {}} />);
    expect(out).not.toContain("Raise my trigger");
    expect(out).toContain("Your trigger is already higher than this would set it.");
  });
  it("during the pause shows the pause text and no button and no no-raise line", async () => {
    const paused: WeekendWarning = { ...warning, paused: true, healthFactorAtEstimate: "1.17", stress: null };
    const out = await html(<PauseWarning warning={paused} rule={rule} bounds={bounds} walletReady formOpen={false} onRaise={() => {}} />);
    expect(out).toContain("Based on weekend futures prices, your health factor could be about 1.17.");
    expect(out).not.toContain("Raise my trigger");
    expect(out).not.toContain("raise-trigger");
  });
  it("before the pause with no stress figure, shows nothing at all", async () => {
    const out = await html(<PauseWarning warning={{ ...warning, stress: null }} rule={rule} bounds={bounds} walletReady formOpen={false} onRaise={() => {}} />);
    expect(out).toBe("");
  });
});
