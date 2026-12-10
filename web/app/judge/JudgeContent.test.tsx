import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { JudgeContent } from "./JudgeContent";
import { judgeView } from "@/lib/judgeView";
import { OWNER_POWERS, knownLimits } from "@/lib/limits";
import { guardLimits } from "@/lib/termsConfig";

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
  it("has no repo link and no mainnet link beyond the deployed guard and its deploy transaction while the values are missing", async () => {
    const out = await html(<JudgeContent view={judgeView({})} repoUrl={undefined} />);
    const hrefs = [...out.matchAll(/href="([^"]*)"/g)].map((m) => m[1]).filter((h) => !h!.startsWith("#") && !h!.startsWith("/"));
    expect(new Set(hrefs)).toEqual(new Set([`https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code`, `https://basescan.org/tx/0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949`]));
    expect(out).toContain("filled at mainnet deploy");
  });
  it("links the mainnet values and the repository files once they exist", async () => {
    const out = await html(<JudgeContent view={judgeView({ guard, protectTx: tx })} repoUrl={repo} />);
    expect(out).toContain(`href="https://basescan.org/address/${guard}#code"`);
    expect(out).toContain(`href="https://basescan.org/tx/${tx}"`);
    expect(out).toContain(`href="${repo}/blob/main/FORK_FACTS.md"`);
  });
  it("opens with the two-minute block, above the table, the drill and the numbers", async () => {
    const out = await html(<JudgeContent view={judgeView({})} repoUrl={undefined} />);
    const at = out.indexOf("Verify in 2 minutes");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(out.indexOf('id="verify"'));
    expect(at).toBeLessThan(out.indexOf('id="measured"'));
    expect(at).toBeLessThan(out.indexOf('id="receipts"'));
    expect(out.match(/data-quick-row/g)?.length).toBe(3);
    expect(out).toContain("Replay the drill");
    expect(out).toContain("about 1 minute");
  });
  it("links the deployed guard's source and shows no live link in the receipt row while its value is empty", async () => {
    const out = await html(<JudgeContent view={judgeView({})} repoUrl={undefined} />);
    const block = out.slice(out.indexOf("Verify in 2 minutes"), out.indexOf('id="verify"'));
    const rows = block.split("</tr>").filter((r) => r.includes("data-quick-row"));
    expect(rows.length).toBe(3);
    expect(rows[1]).toContain(`href="https://basescan.org/address/0x4542E059B49391e515977D17F1E1E17bEcF8E493#code"`);
    expect(rows[2]).toContain("filled at mainnet deploy");
    expect(rows[2]).not.toContain("<a ");
  });
  it("links the two mainnet rows once the values exist", async () => {
    const out = await html(<JudgeContent view={judgeView({ guard, protectTx: tx })} repoUrl={undefined} />);
    const block = out.slice(out.indexOf("Verify in 2 minutes"), out.indexOf('id="verify"'));
    expect(block).toContain(`href="https://basescan.org/address/${guard}#code"`);
    expect(block).toContain(`href="https://basescan.org/tx/${tx}"`);
  });
  it("shows the same fall with and without the guard from one run, with the fork label, block and date", async () => {
    const out = await html(<JudgeContent view={judgeView({})} repoUrl={undefined} />);
    const at = out.indexOf('id="guard-compare"');
    expect(at).toBeGreaterThan(0);
    const sec = out.slice(at, out.indexOf("</section>", at));
    expect(sec).toContain("With the guard");
    expect(sec).toContain("1.06");
    expect(sec).toContain("Not liquidated");
    expect(sec).toContain("Without the guard");
    expect(sec).toContain("0.93");
    expect(sec).toContain("Liquidated");
    expect(sec).toContain("Replay on a copy of Base");
    expect(sec).toContain("62,300,000");
    expect(sec).toContain("2026-12-09");
    expect(sec).toContain("The guard cannot save every loan");
    expect(sec).not.toContain("<button");
  });
  it("states the owner powers and each known limit, from the one shared text", async () => {
    const out = await html(<JudgeContent view={judgeView({})} repoUrl={undefined} />);
    const at = out.indexOf('id="owner-limits"');
    expect(at).toBeGreaterThan(0);
    const sec = out.slice(at, out.indexOf("</section>", at));
    const esc = (t: string): string => t.replaceAll("&", "&amp;").replaceAll("'", "&#x27;").replaceAll('"', "&quot;");
    expect(sec).toContain(">Owner powers</th>");
    expect(sec).toContain(esc(OWNER_POWERS));
    expect(sec).toContain(">Known limits</th>");
    const lines = knownLimits(guardLimits());
    for (const line of lines) expect(sec).toContain(esc(line));
    expect(sec.match(/data-limit-line/g)?.length).toBe(lines.length);
  });
  it("puts every table in a focusable plate card and gives the page heading the design heading class", async () => {
    const out = await html(<JudgeContent view={judgeView({})} repoUrl={undefined} />);
    const tables = out.match(/<table/g)?.length ?? 0;
    expect(tables).toBeGreaterThanOrEqual(6);
    const plates = out.match(/<div [^>]*class="t-judge-plate"[^>]*>/g) ?? [];
    expect(plates.length).toBe(tables);
    for (const tag of plates) {
      expect(tag).toContain('tabindex="0"');
      expect(tag).toContain('role="region"');
      expect(tag).toMatch(/aria-label="[^"]+"/);
    }
    expect(out).toContain('<h1 class="t-h1">Verify it yourself</h1>');
  });
  it("styles the plate like the design card: 18px radius, 6px shadow, 6px by padding", async () => {
    const css = (await import("node:fs")).readFileSync(new URL("../design.css", import.meta.url), "utf8");
    const rule = css.match(/\.t-judge-plate \{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("border-radius: 18px");
    expect(rule).toContain("box-shadow: 0 6px 0 var(--shadow)");
    expect(rule).toContain("padding: 6px var(--ppad)");
  });
  it("shows the design focus ring on a focused plate", async () => {
    const css = (await import("node:fs")).readFileSync(new URL("../design.css", import.meta.url), "utf8");
    const rule = css.match(/\.t-judge-plate:focus-visible \{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("outline: 3px solid var(--focus)");
    expect(rule).toContain("outline-offset: 2px");
  });
});
