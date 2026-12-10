import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { JudgeContent } from "./JudgeContent";
import { judgeView } from "@/lib/judgeView";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const guard = "0x2222222222222222222222222222222222222222";
const tx = "0x" + "cd".repeat(32);

// One test over every mainnet receipt link on the page: the text around each one (its table row or its paragraph) says "builder test".
describe("every mainnet receipt link on the judge page carries the label builder test", () => {
  it("holds for each link, so a new link cannot miss it", async () => {
    const values = { guard, protectTx: tx };
    const page = (await html(<JudgeContent view={judgeView(values)} repoUrl={undefined} />));
    // The guard deploy is not a protect: it carries no label. Any other transaction link is a protect and must carry it.
    const deployTx = "0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949";
    const blocks = page.split(/<\/tr>|<\/p>/).filter((b) => b.includes("basescan.org/tx/") && !b.includes(deployTx));
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    for (const b of blocks) expect(b, b.slice(-160)).toContain("builder test");
  });
});
