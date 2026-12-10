import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DrillReplay } from "./DrillReplay";
import { drillView } from "@/lib/drillView";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

describe("DrillReplay", () => {
  it("opens on the first step with the fork label and a next-step button", async () => {
    const out = await html(<DrillReplay view={drillView({})} />);
    expect(out).toContain("recorded on a Base mainnet fork at block 62,300,000");
    expect(out).toContain("Step 1 of 5");
    expect(out).toContain("staged");
    expect(out).toContain("Next step");
    expect(out).not.toContain("Health factor after");
  });
  it("shows no mainnet receipt link until it exists", async () => {
    expect(await html(<DrillReplay view={drillView({})} />)).not.toContain("basescan.org");
    const tx = "0x" + "ef".repeat(32);
    expect(await html(<DrillReplay view={drillView({ protectTx: tx })} />)).toContain(`href="https://basescan.org/tx/${tx}"`);
  });
  it("opens on the last step, with the receipt, when asked to start at the receipt", async () => {
    const out = await html(<DrillReplay view={drillView({})} startAtReceipt />);
    expect(out).toContain("Step 5 of 5");
    expect(out).toContain("Health factor after");
    expect(out).toContain("Start again");
  });
});
