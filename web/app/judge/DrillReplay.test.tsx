import { readFileSync } from "node:fs";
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
const text = (s: string) => s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("DrillReplay", () => {
  it("starts closed: the plate, the sentence and the button, with no step yet", async () => {
    const out = await html(<DrillReplay view={drillView({})} />);
    expect(out).toContain("We recorded what happened when a stock fell 15% with the guard on. It ran on a copy of Base.");
    expect(out).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Replay the test run<\/button>/);
    expect(out).not.toContain("Step 1 of 5");
    expect(out).not.toContain("Next step");
  });
  it("opens on step 1 with the recording's label in plain words and the block in small print", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(out).toContain("Recorded on a copy of Base. No real money.");
    expect(out).not.toContain("recorded on a Base mainnet fork");
    expect(out).toMatch(/<small[^>]*class="tv-small"[^>]*>Block 62,300,099<\/small>/);
    expect(out).toContain("Step 1 of 5");
    expect(text(out)).toContain("Copy of Base at block 62,300,000");
    expect(out).toContain("Next step");
    expect(out).not.toContain("Health factor after");
  });
  it("draws a timeline of 5 dots with the plain step names, the first one current", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    const at = out.indexOf('class="tv-tl"');
    const tl = out.slice(out.lastIndexOf("<ol", at), out.indexOf("</ol>", at));
    expect(tl.match(/<li/g)).toHaveLength(5);
    expect(tl.match(/class="tv-dot/g)).toHaveLength(5);
    expect(text(tl)).toBe(" Loan open Guard on Price falls Price settled Tutela steps in ");
    expect(tl.match(/aria-current="step"/g)).toHaveLength(1);
    expect(tl.indexOf("aria-current")).toBeLessThan(tl.indexOf("Guard on"));
    expect(out).not.toContain("staged");
  });
  it("shows the big health factor with its plate, and the rail with the recorded trigger and target", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(out).toMatch(/<span class="tv-hf[^"]*">1\.30<\/span>/);
    expect(out).toMatch(/class="tv-st tv-st-ok"[^>]*>(?:<[^>]*><\/[^>]*>)?Healthy</);
    expect(out).toMatch(/class="t-rail"[^>]*aria-label="Rail from 1\.00 to 1\.60\. Liquidation at 1\.00\. Trigger at 1\.15, target at 1\.25, health factor 1\.30\./);
    expect(out).toContain("trigger 1.15");
    expect(out).toContain("target 1.25");
    expect(out).toMatch(/class="knob"[^>]*style="left:50(\.\d+)?%/);
  });
  it("labels the price 'Stock price', never 'Oracle price' or 'Aave price', and shows the recorded price", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(text(out)).toContain("Stock price");
    expect(text(out)).toContain("149.91 USD");
    expect(out).not.toContain("Oracle price");
    expect(out).not.toContain("Aave price");
  });
  it("draws the price line with one dot at the first recorded price and no trigger line", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(out.match(/class="tv-pdot/g)).toHaveLength(1);
    expect(out.match(/<polyline/g)).toHaveLength(1);
    expect(out).not.toContain("your trigger");
  });
  it("shows the guard switch off at step 1", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(out).toMatch(/role="img"[^>]*aria-label="Guard switch: off"/);
  });
  it("shows no note about a mainnet protect that does not exist, and no 'none recorded' line", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(out).not.toMatch(/Mainnet protect|None is recorded|none recorded yet|basescan\.org/);
  });
  it("links the mainnet protect once it exists, as our real rescue on Base", async () => {
    const tx = "0x" + "ef".repeat(32);
    const out = await html(<DrillReplay view={drillView({ protectTx: tx })} />);
    expect(out).toContain(`href="https://basescan.org/tx/${tx}"`);
    expect(out).toContain(`<a href="https://basescan.org/tx/${tx}">See our real rescue on Base</a>`);
    expect(out).not.toContain("our test");
    expect(out).not.toContain("not yet");
  });
  it("shows no 'protect mined' line or transaction hash at the last step", async () => {
    const out = await html(<DrillReplay view={drillView({})} startAtReceipt />);
    expect(out).not.toMatch(/protect mined|0xa60e/);
  });
  it("opens on the last step when asked: the guard on, the loan saved, and the receipt card", async () => {
    const out = await html(<DrillReplay view={drillView({})} startAtReceipt />);
    expect(out).toContain("Step 5 of 5");
    expect(out).toMatch(/aria-label="Guard switch: on"/);
    expect(out).toMatch(/<span class="tv-hf[^"]*">1\.2566<\/span>/);
    expect(out).toContain('class="t-rcard"');
    expect(out).toContain("Health factor after");
    expect(text(out)).toContain("Health factor before 1.1049");
    expect(out).toContain("Start again");
  });
  it("keeps the full receipt behind 'See a full receipt', closed", async () => {
    const out = await html(<DrillReplay view={drillView({})} startAtReceipt />);
    expect(out).toMatch(/<details(?![^>]*open)[^>]*>\s*<summary[^>]*>See a full receipt<\/summary>/);
    const full = out.slice(out.indexOf("See a full receipt"));
    expect(text(full)).toContain("Stock sold 1.734824 NVDAc");
    expect(text(full)).toContain("Minimum sale price 124.2679 USDC per NVDAc");
  });
  it("does not show the receipt before the last step", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(out).not.toContain("t-rcard");
    expect(out).not.toContain("See a full receipt");
  });
  it("keeps the recorded note of a step in small print", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(out).toContain("The loan is healthy. The guard is off.");
    expect(out).not.toMatch(/FeeAtCeiling|feePpm/);
  });
});

describe("the replay and the other recorded run", () => {
  it("never shows 0.93, 1.06 or a second-run block: the with and without cards are their own section on each page", async () => {
    for (const props of [{}, { initiallyOpen: true }, { startAtReceipt: true }]) {
      const out = await html(<DrillReplay view={drillView({})} {...props} />);
      expect(out).not.toMatch(/0\.93|1\.06|Same fall, two copies|second recorded run/i);
    }
  });
});

describe("the guard switch", () => {
  it("says the state in a word beside the switch: Guard off at step 1, Guard on at the receipt", async () => {
    const first = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(first).toMatch(/<strong[^>]*class="tv-gword"[^>]*>Guard off<\/strong>/);
    const last = await html(<DrillReplay view={drillView({})} startAtReceipt />);
    expect(last).toMatch(/<strong[^>]*class="tv-gword"[^>]*>Guard on<\/strong>/);
  });
  it("marks the selected key, the one that is on, with the v5 switch's selected style in both themes", async () => {
    const off = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(off).toMatch(/class="t-switch"[^>]*role="img"|role="img"[^>]*class="t-switch"/);
    expect(off).toMatch(/data-on="false"[^>]*>On<\/span><span[^>]*data-on="true"[^>]*>Off</);
    const on = await html(<DrillReplay view={drillView({})} startAtReceipt />);
    expect(on).toMatch(/data-on="true"[^>]*>On<\/span><span[^>]*data-on="false"[^>]*>Off</);
  });
  it("styles the key like the loan page's switch: white and dark ink when selected, grey on the dark slot when not", () => {
    const css = readFileSync(`${__dirname}/../design.css`, "utf8");
    expect(css).toMatch(/\.t-switch \.key\[data-on="true"\][^}]*background: #FFFFFF[^}]*color: #0A0B0D/);
    const rest = css.match(/\.t-switch \.key \{[^}]*\}/)?.[0] ?? "";
    expect(rest).toContain("color: #B1B7C3");
    expect(rest).toContain("background: transparent");
  });
});

describe("DrillReplay on another page", () => {
  it("takes the section and heading classes of its page, and keeps the same words", async () => {
    const out = await html(<DrillReplay view={drillView({})} sectionClassName="tl-wrap tl-sec tv-sec" headingClassName="tl-h2" />);
    expect(out).toMatch(/<section[^>]*id="drill"[^>]*class="tl-wrap tl-sec tv-sec"|<section[^>]*class="tl-wrap tl-sec tv-sec"[^>]*id="drill"/);
    expect(out).toMatch(/<h2[^>]*class="tl-h2"[^>]*>Replay the test run<\/h2>/);
    expect(out).toContain("We recorded what happened when a stock fell 15% with the guard on. It ran on a copy of Base.");
  });
  it("announces each step once, in one hidden live line, never the focused group", async () => {
    const out = await html(<DrillReplay view={drillView({})} initiallyOpen />);
    expect(out).not.toMatch(/<[^>]*id="drill-steps"[^>]*aria-live/);
    expect(out.match(/aria-live/g)).toHaveLength(1);
    expect(out).toMatch(/<p[^>]*class="tv-sr"[^>]*aria-live="polite"[^>]*>Showing 1 of 5, Loan open\. Health factor 1\.30, Healthy\.<\/p>|<p[^>]*aria-live="polite"[^>]*class="tv-sr"[^>]*>Showing 1 of 5, Loan open\. Health factor 1\.30, Healthy\.<\/p>/);
  });
});

describe("the price line follows the step time", () => {
  it("sets the drawing time of the newest segment to the step's hold, 3 s or 4.5 s for 'Price settled'", async () => {
    const out = await html(<DrillReplay view={drillView({})} startAtReceipt />);
    expect(out).toMatch(/style="[^"]*--seg-ms:3000ms/);
  });
});

describe("the replay styles", () => {
  const css = readFileSync(`${__dirname}/verify.css`, "utf8");
  it("lets the health factor card fit its content: it spans no second row, and the guard well takes the full row below", () => {
    expect(css).not.toMatch(/\.tv-wHf[^}]*grid-row: span 2/);
    expect(css).toMatch(/\.tv-wGuard[^}]*grid-column: 1 \/ -1/);
  });
  it("reveals the newest price segment over the step time with a clip, only when motion is allowed, and never as a dashed stroke", () => {
    const at = css.indexOf("prefers-reduced-motion: no-preference");
    expect(css.slice(0, at)).not.toMatch(/\.tv-seg[^}]*animation/);
    expect(css.slice(at)).toMatch(/\.tv-seg[^}]*animation: tvDraw var\(--seg-ms\)/);
    expect(css).toMatch(/@keyframes tvDraw \{[^}]*clip-path: inset\([^}]*\}[^}]*clip-path: inset\(/);
    // A dash pattern with a non-scaling stroke makes one-pixel dashes: the line would stay dashed after the draw.
    expect(css).not.toMatch(/stroke-dasharray|stroke-dashoffset/);
  });
  it("leaves the newest segment a plain solid line after the draw", async () => {
    const out = await html(<DrillReplay view={drillView({})} startAtReceipt />);
    expect(out).not.toMatch(/pathLength|stroke-dasharray/i);
  });
  it("moves the rail knob only when the reader has not asked for less motion", () => {
    const at = css.indexOf("prefers-reduced-motion: no-preference");
    expect(css.slice(0, at)).not.toMatch(/\.knob[^}]*transition/);
    expect(css.slice(at)).toMatch(/\.knob[^}]*transition/);
  });
  it("puts the two wells side by side from 720px up, so 1440px has no empty half", () => {
    expect(css).toMatch(/@media \(min-width: 720px\)[^@]*\.tv-runGrid[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  });
});
