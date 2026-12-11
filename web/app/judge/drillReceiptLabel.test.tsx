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

describe("the mainnet receipt link beside the test run replay", () => {
  it("says it is our real rescue on Base", async () => {
    const tx = "0x" + "cd".repeat(32);
    const page = await html(<DrillReplay view={drillView({ protectTx: tx })} />);
    const blocks = page.split(/<\/tr>|<\/p>/).filter((b) => b.includes("basescan.org/tx/"));
    expect(blocks.length).toBe(1);
    expect(blocks[0]).toContain("See our real rescue on Base");
    expect(blocks[0]).not.toContain("our test");
  });
});
