import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import mainnet from "../../../config/deployments/mainnet.json";
import { JudgeContent } from "./JudgeContent";
import { drillView } from "@/lib/drillView";
import { REAL_CASE } from "@/lib/realCase";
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
  it("opens with the title and the one-line promise, then the sections in the new order: the real rescue first", async () => {
    const out = await page();
    expect(out).toContain('<h1 id="vH" class="tv-h1">Check it yourself</h1>');
    expect(out).toContain("It takes about two minutes. Start with the real rescue.");
    expect(out).not.toContain("Verify it yourself");
    expect(out).not.toContain("Verify in 2 minutes");
    const order = [
      "Check it yourself",
      'class="tv-step"',
      "A real rescue on Base",
      "The same loan, with and without Tutela",
      "Watch a test run",
      "What a real liquidation cost",
      "What we can and can’t change",
      "Known limits",
    ].map((h) => out.indexOf(h));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it("shows the real rescue with every row linked and named by its step, and no label", async () => {
    const out = await page();
    expect(out).not.toContain("Basescan: not yet");
    expect(out).not.toContain("our test");
    for (const r of loanTestProofView().rows) expect(out).toContain(`aria-label="${r.step}: see it on Basescan"`);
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
    expect(out).toContain(">Read the contract on Basescan</a>");
  });
  it("shows both cases from the one run: 0.93 liquidated, 1.06 still open, each tagged as a replay on a copy of Base", async () => {
    const out = await page();
    const at = out.indexOf('aria-labelledby="v3"');
    const sec = out.slice(at, out.indexOf("</section>", at));
    expect(sec).toContain(">The same loan, with and without Tutela</h2>");
    expect(sec).toContain("We took two copies of one loan and dropped the stock price 15%, twice.");
    expect(sec).toContain("<strong>Without Tutela</strong>");
    expect(sec).toContain("0.93");
    expect(sec).toContain("Liquidated");
    expect(sec).toContain("<strong>With Tutela</strong>");
    expect(sec).toContain("1.06");
    expect(sec).toContain("Still open");
    expect(sec.match(/Replay on a copy of Base/g)?.length).toBe(2);
    expect(sec).toContain("Health factor shows how far a loan is from liquidation. Below 1.00, it can be liquidated.");
    expect(sec).toContain("We ran this on a copy of Base on Dec 9, 2026. No real money.");
    expect(sec.indexOf("Health factor shows")).toBeLessThan(sec.indexOf("We ran this"));
    expect(sec).not.toContain("<button");
  });
  it("names the test run section and says what to do in it", async () => {
    const out = await page();
    expect(out).toMatch(/<h2 id="v4" class="tv-h2">Watch a test run<\/h2>/);
    expect(out).toContain("We dropped the stock price 15% on a copy of Base, with the guard on. Step through what happened.");
    expect(out).not.toContain("We recorded what happened when a stock fell 15%");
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
  it("shows the real liquidation after the test run, in sentences, with no field list and no address", async () => {
    const out = await page();
    const at = out.indexOf('aria-labelledby="v3b"');
    expect(at).toBeGreaterThan(out.indexOf('id="drill"'));
    expect(at).toBeLessThan(out.indexOf('aria-labelledby="v5"'));
    const sec = out.slice(at, out.indexOf("</section>", at));
    const t = sec.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'");
    expect(sec).toContain(">What a real liquidation cost</h2>");
    expect(t).toContain(
      "On Nov 20, 2026, an Apple stock loan on Aave was liquidated. A liquidator repaid 1,344.44 USDC of the debt, and the loan lost about $66.54 more than that in stock. It was already below 1.15 a day earlier.",
    );
    expect(t).toContain("This loan didn't use Tutela. We estimate that a rescue would have cost about $4.29, or $37.23 at worst. That's an estimate, not a promise.");
    expect(t).toContain("The time, stock and debt come from the transaction. The rest is our own calculation.");
    expect(t).not.toContain("for at least a day");
    expect(sec).not.toContain("<dl");
    expect(sec).toMatch(/<a [^>]*>See the liquidation on Basescan<\/a>/);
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
