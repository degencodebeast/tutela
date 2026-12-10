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
  it("starts closed: the plate, the sentence and the button, with no step yet", async () => {
    const out = await html(<DrillReplay view={drillView({})} />);
    expect(out).toContain("The test run is a recording of one price fall of 15% on a copy of Base, with the guard on. Step through our recorded test.");
    expect(out).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Replay the test run<\/button>/);
    expect(out).not.toContain("Step 1 of 5");
    expect(out).not.toContain("Next step");
  });
  it("names the recording's block when it is open, from the drill file", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(out).toContain("recorded on a Base mainnet fork at block 62,300,000");
    expect(out).toContain("Step 1 of 5");
    expect(out).toContain("staged");
    expect(out).toContain("Next step");
    expect(out).not.toContain("Health factor after");
  });
  it("says not yet for the mainnet protect, and links no transaction", async () => {
    const out = await html(<DrillReplay view={drillView({})} />);
    expect(out).toContain("Mainnet protect: not yet. None is recorded in this repository.");
    expect(out).not.toContain("basescan.org");
  });
  it("links the mainnet protect once it exists, labelled builder test", async () => {
    const tx = "0x" + "ef".repeat(32);
    const out = await html(<DrillReplay view={drillView({ protectTx: tx })} />);
    expect(out).toContain(`href="https://basescan.org/tx/${tx}"`);
    expect(out).toContain("builder test");
    expect(out).not.toContain("not yet");
  });
  it("opens on the last step, with the receipt, when asked to start at the receipt", async () => {
    const out = await html(<DrillReplay view={drillView({})} startAtReceipt />);
    expect(out).toContain("Step 5 of 5");
    expect(out).toContain("Health factor after");
    expect(out).toContain("Start again");
  });
});

describe("DrillReplay on another page", () => {
  it("takes the section and heading classes of its page, and keeps the same words", async () => {
    const out = await html(<DrillReplay view={drillView({})} sectionClassName="tl-wrap tl-sec tv-sec" headingClassName="tl-h2" />);
    expect(out).toMatch(/<section[^>]*id="drill"[^>]*class="tl-wrap tl-sec tv-sec"|<section[^>]*class="tl-wrap tl-sec tv-sec"[^>]*id="drill"/);
    expect(out).toMatch(/<h2[^>]*class="tl-h2"[^>]*>Replay the test run<\/h2>/);
    expect(out).toContain("The test run is a recording of one price fall of 15% on a copy of Base, with the guard on.");
  });
  it("announces only the step number in a separate hidden live line, never the focused group", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(out).not.toMatch(/<[^>]*id="drill-steps"[^>]*aria-live/);
    expect(out).toMatch(/<p[^>]*class="tv-sr"[^>]*aria-live="polite"[^>]*>Showing 1 of 5 steps<\/p>|<p[^>]*aria-live="polite"[^>]*class="tv-sr"[^>]*>Showing 1 of 5 steps<\/p>/);
  });
});
