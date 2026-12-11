import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GapPanel } from "./GapPanel";

async function render(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const WINDOW = "Chainlink feed data on Base, Sep 1 to Dec 1, 2026";
const gaps = [
  { symbol: "NVDA", percent: "7.13", direction: "down" as const, date: "2026-10-09", historyFrom: "2026-09-01", before: "201.50", after: "187.14" },
  { symbol: "TSLA", percent: "4.50", direction: "up" as const, date: "2026-09-04", historyFrom: "2026-09-17", before: "330.10", after: "344.97" },
];

describe("GapPanel", () => {
  it("states a shorter history plainly and only for the stock that has one", async () => {
    const html = await render(<GapPanel data={{ window: WINDOW, gaps }} held={[]} />);
    expect(html.match(/history from/g)).toHaveLength(1);
    expect(html).toContain("history from 2026-09-17");
  });
  it("shows each stock's worst gap with its direction, date and both prices", async () => {
    const html = await render(<GapPanel data={{ window: WINDOW, gaps }} held={[]} />);
    expect(html).toContain("2026-10-09");
    expect(html).toContain("2026-09-04");
    expect(html).toMatch(/NVDA[\s\S]*7\.13%[\s\S]*down/);
    expect(html).toMatch(/TSLA[\s\S]*4\.50%[\s\S]*up/);
    expect(html).toContain("$201.50");
    expect(html).toContain("$187.14");
  });
  it("names the window and source and says past moves do not limit future ones", async () => {
    const html = await render(<GapPanel data={{ window: WINDOW, gaps }} held={[]} />);
    expect(html).toContain(WINDOW);
    expect(html).toContain(`${WINDOW}. A weekend or holiday counts as one overnight move. Prices can move more than they have before.`);
  });
  it("marks only the held stocks", async () => {
    const html = await render(<GapPanel data={{ window: WINDOW, gaps }} held={["TSLAc"]} />);
    expect(html.match(/data-held="true"/g)).toHaveLength(1);
    expect(html).toMatch(/TSLA[\s\S]*in this loan/);
  });
  it("shows a plain message when the gaps could not be read", async () => {
    const html = await render(<GapPanel data={null} held={[]} />);
    expect(html).toContain("We couldn&#x27;t load past price moves.");
    expect(html).not.toContain("gap-row");
    expect(html).not.toContain("Date");
  });
});
