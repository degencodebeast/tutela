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
const repo = "https://example.test/tutela";

describe("JudgeContent", () => {
  it("shows every verify row, each number group under its label, and the weekday fact", async () => {
    const out = await html(<JudgeContent view={judgeView({})} repoUrl={undefined} />);
    expect(out.match(/data-verify-row/g)?.length).toBe(10);
    expect(out).toContain("market replay, Sep 1 to Nov 30, 12 weekends; weekend news risk not measured");
    expect(out).toContain("Replay on a copy of Base");
    expect(out).toContain("builder test");
    expect(out).toContain("All 47 Base liquidations from 2026-09-25 to 2026-11-20 fell on weekdays");
    expect(out).toContain("-2.62% (NVDA, 2026-11-09)");
    expect(out).toContain("Guard address and verified source");
  });
  it("has no mainnet link and no repo link while the values are missing", async () => {
    const out = await html(<JudgeContent view={judgeView({})} repoUrl={undefined} />);
    expect(out).not.toContain("basescan.org");
    expect(out).not.toMatch(/href="(?!#|\/)/);
    expect(out).toContain("filled at mainnet deploy");
  });
  it("links the mainnet values and the repository files once they exist", async () => {
    const out = await html(<JudgeContent view={judgeView({ guard, protectTx: tx })} repoUrl={repo} />);
    expect(out).toContain(`href="https://basescan.org/address/${guard}#code"`);
    expect(out).toContain(`href="https://basescan.org/tx/${tx}"`);
    expect(out).toContain(`href="${repo}/blob/main/FORK_FACTS.md"`);
  });
});
