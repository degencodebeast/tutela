import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FridayWarning } from "./FridayWarning";
import type { WeekendWarning } from "@/lib/weekendWarning";

async function html(node: React.ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const warning: WeekendWarning = { paused: false, pauseStart: "2026-12-05T01:00:00Z", pauseEnd: "2026-12-07T01:00:00Z", healthFactorAtEstimate: "1.19" };
const rule = { active: true, trigger: "1.15", target: "1.30", stockReserveId: 1, stockSymbol: "NVDAc" };
const bounds = { minTrigger: 112, maxTrigger: 135, minTargetGap: 5, maxTarget: 160 };

describe("FridayWarning", () => {
  it("states the estimate and the trigger and offers the button", async () => {
    const out = await html(<FridayWarning warning={warning} rule={rule} bounds={bounds} walletReady formOpen={false} onRaise={() => {}} />);
    expect(out).toContain("health factor is 1.19");
    expect(out).toContain("trigger is 1.15");
    expect(out).toContain("The guard cannot act inside the price jump when the market reopens.");
    expect(out).toContain("Raise my trigger");
    expect(out).not.toMatch(/disabled/);
    expect(out).not.toMatch(/safe|guarantee|insur/i);
  });
  it("shows the button off when the wallet cannot sign, and while the form is open", async () => {
    const off = await html(<FridayWarning warning={warning} rule={rule} bounds={bounds} walletReady={false} formOpen={false} onRaise={() => {}} />);
    expect(off).toMatch(/<button[^>]*disabled/);
    const open = await html(<FridayWarning warning={warning} rule={rule} bounds={bounds} walletReady formOpen onRaise={() => {}} />);
    expect(open).toMatch(/<button[^>]*disabled/);
  });
  it("shows no button when the new trigger would not be above the current one", async () => {
    const out = await html(<FridayWarning warning={warning} rule={{ ...rule, trigger: "1.35" }} bounds={bounds} walletReady formOpen={false} onRaise={() => {}} />);
    expect(out).not.toContain("Raise my trigger");
    expect(out).toContain("Your trigger is already at or above the level this button would set.");
  });
});
