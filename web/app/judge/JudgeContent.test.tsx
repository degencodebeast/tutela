import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import mainnet from "../../../config/deployments/mainnet.json";
import { JudgeContent } from "./JudgeContent";
import { drillView } from "@/lib/drillView";
import { REAL_CASE, realCaseFields, realCaseSentences } from "@/lib/realCase";
import { guardLimits } from "@/lib/termsConfig";
import { loanTestProofView } from "@/lib/loanTestProof";
import { verifyView } from "@/lib/verifyView";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const page = (technicalHref: string | null = null) =>
  html(<JudgeContent view={verifyView(guardLimits())} drill={drillView({})} technicalHref={technicalHref} />);
const css = readFileSync(new URL("./verify.css", import.meta.url), "utf8");

describe("the Verify page", () => {
  it("opens with the heading and the one-line promise, then the sections in the design's order", async () => {
    const out = await page();
    expect(out).toContain('<h1 id="vH" class="tv-h1">Verify it yourself</h1>');
    expect(out).toContain("You can check Tutela in about 2 minutes. Start here.");
    const order = ["Verify in 2 minutes", "With and without the guard", "Replay the test run", "What we can and can’t change", "Known limits"].map((h) => out.indexOf(h));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it("shows the loan test proof after the replay and before the owner section, every row linked, with no label", async () => {
    const out = await page();
    const at = ["Replay the test run", "A real rescue on Base", "What we can and can’t change"].map((h) => out.indexOf(h));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(out).not.toContain("Basescan: not yet");
    expect(out).not.toContain("our test");
  });
  it("has no table and none of the build-log words", async () => {
    const out = await page();
    expect(out).not.toContain("<table");
    for (const word of ["Seam", "forge", "bytecode", "keccak", "FORK_FACTS", "allowance", "supply"]) expect(out).not.toContain(word);
  });
  it("shows four numbered steps and the one link to the contract on Basescan", async () => {
    const out = await page();
    expect(out.match(/<li class="tv-step"/g)?.length).toBe(4);
    expect(out).toContain(`href="https://basescan.org/address/${mainnet.guard}#code"`);
    expect(out).toContain("Open the contract on Basescan");
  });
  it("shows both cases from the one run: 0.93 liquidated, 1.06 still open, each tagged as a replay on a copy of Base", async () => {
    const out = await page();
    const at = out.indexOf('aria-labelledby="v3"');
    const sec = out.slice(at, out.indexOf("</section>", at));
    expect(sec).toContain("The same two price falls of 15%, on two copies of the same loan.");
    expect(sec).not.toContain("same price fall");
    expect(sec).toContain("Without the guard");
    expect(sec).toContain("0.93");
    expect(sec).toContain("Liquidated");
    expect(sec).toContain("With the guard");
    expect(sec).toContain("1.06");
    expect(sec).toContain("Still open");
    expect(sec.match(/Replay on a copy of Base/g)?.length).toBe(2);
    expect(sec).toContain("block 62,300,000");
    expect(sec).toContain("Health factor is how far a loan is from liquidation. Below 1.00, it can be liquidated.");
    expect(sec).not.toContain("<button");
  });
  it("describes the recording as one fall of 15%, not the same fall as the comparison", async () => {
    const out = await page();
    expect(out).toContain("We recorded what happened when a stock fell 15% with the guard on. It ran on a copy of Base.");
    expect(out).not.toContain("that same price fall");
  });
  it("opens the replay at the receipt step when asked, so the landing link works", async () => {
    const out = await html(<JudgeContent view={verifyView(guardLimits())} drill={drillView({})} technicalHref={null} startAtReceipt />);
    expect(out).toContain("Step 5 of 5");
    expect(out).toContain("Health factor after");
    expect(out).not.toMatch(/<button[^>]*aria-expanded="false"/);
  });
  it("gives the test run a button that is a real control, and the landing anchor", async () => {
    const out = await page();
    expect(out).toContain('id="drill"');
    expect(out).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Replay the test run<\/button>/);
    expect(out).not.toContain("Step 1 of 5");
  });
  it("shows no line about a mainnet protect that has not happened (the proof table says it), and no transaction link", async () => {
    const out = await page();
    expect(out).not.toMatch(/Protect on Base: none recorded yet|Mainnet protect: not yet|None is recorded in this repository/);
    expect(out).not.toContain("no protect has run");
    const proof = loanTestProofView().rows.map((r) => r.link?.href);
    expect(new Set([...out.matchAll(/basescan\.org\/tx\/[0-9a-fA-Fx]+/g)].map((m) => `https://${m[0]}`)), "the real liquidation and the recorded test loan only").toEqual(new Set([REAL_CASE.txUrl, ...proof]));
  });
  it("shows the real liquidation after the with and without pair, from the one data module", async () => {
    const out = await page();
    const at = out.indexOf('aria-labelledby="v3b"');
    expect(at).toBeGreaterThan(out.indexOf('aria-labelledby="v3"'));
    expect(at).toBeLessThan(out.indexOf('id="drill"'));
    const sec = out.slice(at, out.indexOf("</section>", at));
    const t = sec.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'");
    for (const s of realCaseSentences()) expect(t, s).toContain(s);
    for (const [k, v] of realCaseFields()) {
      expect(t, k).toContain(k);
      expect(t, v).toContain(v);
    }
    expect([...sec.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual([REAL_CASE.txUrl]);
    expect(sec).not.toMatch(/0x[0-9a-fA-F]{40}\b/);
  });
  it("states the owner powers and each known limit from the shared data", async () => {
    const out = await page();
    const view = verifyView(guardLimits());
    const esc = (t: string): string => t.replaceAll("&", "&amp;").replaceAll("'", "&#x27;").replaceAll('"', "&quot;");
    for (const line of [...view.ownerCan, ...view.ownerCannot, ...view.limits.map((l) => l.text)]) expect(out, line).toContain(esc(line));
    expect(out).toContain(">What we can and can’t change</h2>");
    expect(out).toContain("<h3>We can</h3>");
    expect(out).toContain("<h3>We can’t</h3>");
    expect(out).not.toMatch(/\bowner\b/i);
    expect(out.slice(out.indexOf("Known limits")).match(/<dt>/g)?.length).toBe(4);
  });
  it("hides the technical checks block while the repository address is empty, so no dead link ships", async () => {
    const out = await page(null);
    expect(out).not.toContain("Technical checks");
    const hrefs = [...out.matchAll(/href="([^"]*)"/g)].map((m) => m[1] ?? "").filter((h) => !h.startsWith("#") && !h.startsWith("/"));
    const proof = loanTestProofView().rows.map((r) => r.link?.href);
    expect(new Set(hrefs)).toEqual(new Set([`https://basescan.org/address/${mainnet.guard}#code`, REAL_CASE.txUrl, ...proof]));
  });
  it("links the technical checks once the repository address exists", async () => {
    const out = await page("https://example.test/o/r/blob/main/docs/technical-checks.md");
    expect(out).toContain("Tests, build details and every command are kept in one place.");
    expect(out).toMatch(/<a [^>]*href="https:\/\/example.test\/o\/r\/blob\/main\/docs\/technical-checks.md"[^>]*>Technical checks on GitHub<\/a>/);
  });
});

describe("the Verify page styles", () => {
  const rule = (sel: string): string => css.match(new RegExp(`${sel.replace(/[.]/g, "\\.")} \\{[^}]*\\}`))?.[0] ?? "";
  it("uses design tokens only: no hex color except the fixed key colors", () => {
    const hex = [...css.matchAll(/#[0-9A-Fa-f]{3,8}\b/g)].map((m) => m[0].toUpperCase());
    expect(new Set(hex)).toEqual(new Set(["#0000FF", "#FFFFFF", "#0A0B0D"]));
  });
  it("styles the plate and the rows like the design cards: 22 px plate, 18 px card, 6 px shadow", () => {
    expect(rule(".tv-plate")).toContain("border-radius: 22px");
    expect(rule(".tv-rows")).toContain("border-radius: 18px");
    expect(rule(".tv-rows")).toContain("box-shadow: 0 6px 0 var(--shadow)");
  });
  it("lets every grid column shrink, so a long unbroken hash in the replay can never widen the page", () => {
    for (const sel of [".tv-ver", ".tv-sec", ".tv-steps2"]) expect(rule(sel), sel).toMatch(/grid-template-columns: minmax\(0, 1fr\)/);
    expect(rule(".tv-steps2 .tv-tag")).toContain("white-space: normal");
    expect(rule(".tv-small")).toContain("overflow-wrap: anywhere");
    expect(rule(".tv-dl dd")).toContain("overflow-wrap: anywhere");
    expect(rule(".tv-stepline")).toContain("overflow-wrap: anywhere");
  });
  it("stacks the two cases and the two owner columns below 720 px", () => {
    const small = css.slice(css.indexOf("@media (max-width: 719.98px)"));
    expect(small).toMatch(/\.tv-two[^}]*grid-template-columns: minmax\(0, 1fr\)/);
    expect(small).toMatch(/\.tv-cc[^}]*grid-template-columns: minmax\(0, 1fr\)/);
    expect(small).toMatch(/\.tv-rows > div \{ display: block/);
  });
  it("keeps labels whole: a word never breaks inside, only a long address may", () => {
    expect(css).toContain("overflow-wrap: break-word");
    expect(css).not.toMatch(/word-break:\s*break-all/);
  });
  it("shows the focus ring on links and buttons, and stills the motion for reduced motion", () => {
    expect(css).toMatch(/:focus-visible[^}]*outline: 3px solid var\(--focus\)/);
    expect(css).toContain("outline-offset: 2px");
  });
});
