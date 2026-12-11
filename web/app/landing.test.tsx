import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { landingReplay } from "@/lib/landing";
import { REAL_CASE, realCaseFields, realCaseSentences } from "@/lib/realCase";
import StartPage from "./page";

async function render(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const saved = process.env.TUTELA_CONFIG;
afterEach(() => {
  if (saved === undefined) delete process.env.TUTELA_CONFIG;
  else process.env.TUTELA_CONFIG = saved;
});
const page = async (config = "config/tutela.json") => {
  process.env.TUTELA_CONFIG = config;
  return render(await StartPage());
};
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'");
const css = readFileSync(path.join(import.meta.dirname, "landing.css"), "utf8");

describe("start page content", () => {
  it("has one h1 and the section headings of the design", async () => {
    const html = await page();
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(text(html)).toContain("A circuit breaker for your stock loan.");
    for (const h of ["The same price fall, twice.", "How it works", "Every rescue leaves a receipt.", "You stay in control.", "Stocks it works with", "What it can’t do", "Check it yourself.", "Paste a Base wallet address."]) {
      expect(html, h).toMatch(new RegExp(`<h2[^>]*>${h}</h2>`));
    }
  });
  it("shows the eight stocks", async () => {
    const html = await page();
    for (const s of ["AAPLc", "AMZNc", "GOOGLc", "METAc", "MSFTc", "NVDAc", "TSLAc", "SPCXc"]) expect(html).toContain(`<li>${s}</li>`);
  });
  it("shows the replay numbers from the recorded run, each with the replay tag", async () => {
    const html = await page();
    const r = landingReplay()!;
    expect(html).toContain(`>${r.withoutGuard}<`);
    expect(html).toContain(`>${r.withGuard}<`);
    expect(html.match(/replay on a copy of Base/g)).toHaveLength(2);
  });
  it("keeps the sample tags on every picture: hero, two charts in the pair, the receipt", async () => {
    const html = await page();
    expect(html.match(/>sample data</g)?.length).toBe(2);
    expect(html.match(/>illustration</g)?.length).toBe(3);
  });
  it("states the limits from the guard limits file", async () => {
    const t = text(await page());
    expect(t).toContain("A sale can be up to 2.5% below the market price.");
    expect(t).toContain("It costs 0.1% of what it repays, plus a tip of up to 2%.");
    expect(t).toContain("Your stock stays in your own Aave loan.");
  });
  it("names the true closed regions", async () => {
    expect(text(await page())).toContain("Not available in the United States or in countries under US sanctions.");
  });
  it("has no sign-up link", async () => {
    expect((await page()).toLowerCase()).not.toContain(["wait", "list"].join(""));
  });
});

describe("the plate words on the start page", () => {
  it("say Below trigger, never Under trigger", async () => {
    const html = await page();
    expect(html).toContain("Below trigger");
    expect(html).not.toContain("Under trigger");
  });
});

describe("the real case section", () => {
  const section = async () => {
    const html = await page();
    const at = html.indexOf('aria-labelledby="h-real"');
    return html.slice(at, html.indexOf("</section>", at));
  };
  it("sits between the price fall pair and How it works, under its own heading", async () => {
    const html = await page();
    const at = ["h-problem", "h-real", "h-how"].map((id) => html.indexOf(`id="${id}"`));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).toMatch(/<h2[^>]*id="h-real"[^>]*>A real loan that was liquidated\.<\/h2>/);
  });
  it("shows each fact from the one data module, with the replay estimate label", async () => {
    const sec = await section();
    const t = text(sec);
    for (const s of realCaseSentences()) expect(t, s).toContain(s);
    for (const [k, v] of realCaseFields()) {
      expect(t, k).toContain(k);
      expect(t, v).toContain(v);
    }
    expect(sec).toContain(">replay estimate<");
  });
  it("links the transaction and nothing else, and names no account", async () => {
    const sec = await section();
    expect([...sec.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual([REAL_CASE.txUrl]);
    expect(sec).not.toMatch(/0x[0-9a-fA-F]{40}\b/);
    expect(sec).not.toMatch(/<img/);
  });
});

describe("start page links", () => {
  it("has no dead link and no GitHub link while the address is empty", async () => {
    const html = await page();
    const hrefs = [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs.filter((h) => h === "#" || h === "")).toEqual([]);
    expect(hrefs.some((h) => /github/i.test(h ?? ""))).toBe(false);
    expect(html).not.toMatch(/>GitHub</);
    expect(hrefs).toContain("https://x.com/use_tutela");
    expect(hrefs).toContain("/terms");
    expect(hrefs).toContain("/loan");
    expect(hrefs).toContain("/judge#drill");
    expect(hrefs).toContain("/judge?drill=receipt#drill");
    for (const anchor of ["#how", "#check"]) expect(hrefs).toContain(anchor);
  });
  it("each link goes where its words say, every time it shows", async () => {
    const html = await page();
    const byText = new Map<string, string[]>();
    for (const m of html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)) {
      const words = (m[2] ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
      byText.set(words, [...(byText.get(words) ?? []), m[1] ?? ""]);
    }
    const expected: Record<string, string[]> = {
      Tutela: ["/"],
      "Open app": ["/loan"],
      "Set up a guard": ["/loan"],
      Verify: ["/judge", "/judge"],
      "Check a loan": ["#check", "#check", "#check"],
      "How it works": ["#how", "#how"],
      "See a full receipt": ["/judge?drill=receipt#drill"],
      "Replay it on the Verify page": ["/judge#drill"],
      Terms: ["/terms"],
      X: ["https://x.com/use_tutela"],
    };
    for (const [words, hrefs] of Object.entries(expected)) expect(byText.get(words), words).toEqual(hrefs);
    // The Verify section keeps its own anchor.
    expect(html).toContain('id="verify"');
  });
  it("Set up a guard opens Your loan, and Check a loan stays on the address box", async () => {
    const html = await page();
    expect(html).toMatch(/<a class="tl-btn2" href="\/loan">Set up a guard<\/a>/);
    expect(html).toMatch(/<a class="tl-btn1" href="#check">Check a loan<\/a>/);
  });
  it("every on-page anchor has a target", async () => {
    const html = await page();
    for (const m of html.matchAll(/href="#([^"]+)"/g)) expect(html, m[1]).toContain(`id="${m[1]}"`);
  });
  it("fork mode: no contract link and no Live on Base chip", async () => {
    const html = await page("config/tutela.json");
    expect(html).not.toMatch(/basescan\.org\/address\//);
    expect(html).not.toContain("Live on Base");
    expect(html).toContain("Replay on a copy of Base");
  });
  it("mainnet mode: the contract link goes to Basescan and the chip shows", async () => {
    const html = await page("config/tutela.mainnet.json");
    expect(html).toMatch(/href="https:\/\/basescan\.org\/address\/0x[0-9a-fA-F]{40}#code"[^>]*>Read the contract</);
    expect(html).toContain("Live on Base.");
    expect(html).not.toContain("Replay on a copy of Base");
  });
});

describe("the address form", () => {
  it("is a real form with the label, the field and the button the checks use", async () => {
    const html = await page();
    expect(html).toContain('action="/health"');
    expect(html).toContain('method="get"');
    expect(html).toMatch(/<label[^>]*for="address"[^>]*>Wallet address<\/label>/);
    expect(html).toMatch(/<input[^>]*id="address"[^>]*name="address"/);
    expect(html).toContain('pattern="0x[0-9a-fA-F]{40}"');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Check a loan<\/button>/);
  });
});

describe("pictures are not controls", () => {
  it("puts the On and Off keys only inside hidden or image-role boxes", async () => {
    const html = await page();
    const switches = [...html.matchAll(/<div class="tl-switch[^"]*"([^>]*)>/g)];
    expect(switches).toHaveLength(2);
    for (const s of switches) expect(s[1]).toContain('aria-hidden="true"');
    // no button, switch role, checkbox or tab stop other than the theme buttons, the menu, the form and links
    expect(html).not.toMatch(/role="(switch|checkbox|button)"/);
    expect(html).not.toMatch(/tabindex="0"/);
    const buttons = [...html.matchAll(/<button[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(buttons.filter((b) => !["", "Check a loan", "Replay the test run"].includes(b ?? ""))).toEqual([]);
    expect([...html.matchAll(/<button type="button" class="t-theme-btn"/g)]).toHaveLength(2);
  });
  it("describes the hero picture as a sample illustration and hides the charts", async () => {
    const html = await page();
    expect(html).toMatch(/role="img" aria-label="Sample illustration[^"]*1\.13[^"]*1\.25/);
    expect(html.match(/<div class="tl-chart" aria-hidden="true"/g)).toHaveLength(3);
  });
  it("keeps the Guard captions out of the markup: they are drawn by CSS, inside the hidden picture", async () => {
    const html = await page();
    expect(html).not.toMatch(/>Guard</);
    expect(css).toMatch(/\.tl-cap::after\s*\{[^}]*content:\s*"Guard"/);
    expect(html.match(/class="tl-cap"/g)).toHaveLength(2);
  });
  it("gives the switch no pointer effect", () => {
    expect(css).toMatch(/\.tl-switch\s*\{[^}]*pointer-events:\s*none/);
  });
});

describe("motion", () => {
  it("starts animations only when the visitor has no reduced-motion setting, and keeps layout still", () => {
    const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\)\s*\{[\s\S]*?\n\}\n/, "");
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\)/);
    expect(outside).not.toMatch(/animation\s*:/);
    // the three states share one grid cell, so the swap never moves anything
    expect(css).toMatch(/\.tl-stack > \*\s*\{[^}]*grid-area:\s*1\/1/);
    const frames = css.split("\n").filter((l) => l.startsWith("@keyframes"));
    expect(frames).toHaveLength(7);
    for (const k of frames) expect(k).not.toMatch(/\b(width|height|margin|top|left|padding)\s*:/);
  });
});

describe("header and footer", () => {
  it("has the landing nav, Open app, the theme button and a footer with Terms and X", async () => {
    const html = await page();
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    for (const l of ["How it works", "Check a loan", "Verify"]) expect(header).toContain(`>${l}<`);
    expect(header).toMatch(/href="\/loan"[^>]*>Open app</);
    // One in the row, and the same button inside the phone Menu (CSS shows one of the two).
    expect([...header.matchAll(/data-testid="theme-button"/g)]).toHaveLength(2);
    expect(header).toContain("Switch to dark mode");
    const footer = html.slice(html.indexOf("<footer"));
    expect(footer).toContain("Built on Base");
    expect(footer).toContain('href="/terms"');
    expect(footer).toMatch(/<a href="\/docs">Docs<\/a>/);
    expect(footer.indexOf(">Docs<")).toBeLessThan(footer.indexOf(">Terms<"));
    expect(footer.indexOf(">Terms<")).toBeLessThan(footer.indexOf(">X<"));
  });
});

describe("layout rules for the widths between phone and desktop", () => {
  it("has a block for 720 to 1023 px that stacks the hero, the receipt, the control block and the form", () => {
    const block = css.match(/@media \(min-width: 720px\) and \(max-width: 1023\.98px\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
    for (const sel of [".tl-hero", ".tl-rec", ".tl-ctl", ".tl-last"]) expect(block, sel).toMatch(new RegExp(`\\${sel}\\s*\\{[^}]*grid-template-columns:\\s*minmax\\(0, 1fr\\)`));
  });
  it("turns the header into the menu below 900 px", () => {
    const block = css.match(/@media \(max-width: 899\.98px\) \{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(block).toMatch(/\.tl-nav\s*\{[^}]*display:\s*none/);
    expect(block).toMatch(/\.tl-menu\s*\{[^}]*display:\s*block/);
  });
  it("lets the form shrink with its plate", () => {
    expect(css).toMatch(/\.tl-form\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  });
  it("moves the corner screws clear of the wells on a phone", () => {
    const phone = css.slice(css.indexOf("@media (max-width: 719.98px)"));
    expect(phone).toMatch(/\.tl-s1\s*\{[^}]*left:\s*4px/);
  });
});

describe("landing column width", () => {
  it("makes the header column fill its parent up to 1328 px, so a flex parent cannot shrink it", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(`${__dirname}/landing.css`, "utf8");
    expect(css).toMatch(/\.tl-wrap \{ width: 100%; max-width: 1328px; margin: 0 auto;/);
  });
});

describe("the replay on the start page", () => {
  const section = async () => {
    const html = await page();
    const at = html.indexOf('id="drill"');
    expect(at).toBeGreaterThan(0);
    const from = html.lastIndexOf("<section", at);
    return html.slice(from, html.indexOf("</section>", at));
  };
  it("sits right after the real case and before How it works, under its own heading", async () => {
    const html = await page();
    const at = ["h-real", 'id="drill"', "h-how"].map((s) => html.indexOf(s));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toMatch(/<h2[^>]*class="tl-h2"[^>]*>Replay the test run<\/h2>/);
  });
  it("is one closed button with the Verify page's words, and shows no step until it is pressed", async () => {
    const sec = await section();
    expect(sec).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Replay the test run<\/button>/);
    expect(text(sec)).toContain("We recorded what happened when a stock fell 15% with the guard on. It ran on a copy of Base.");
    expect(sec).not.toContain("Step 1 of");
    expect(text(sec)).not.toMatch(/none recorded yet|Mainnet protect/);
  });
  it("needs no wallet and no form, and calls no chain", async () => {
    const sec = await section();
    expect(sec).not.toMatch(/<form|<input|wallet/i);
  });
  it("opens the same recording as the Verify page, labelled as a recording on a copy of Base", async () => {
    const { drillView } = await import("@/lib/drillView");
    const { readJudgeSources } = await import("@/lib/judgeSources");
    const view = drillView(await readJudgeSources());
    expect(view.label).toBe("Recorded on a copy of Base. No real money.");
    expect(view.forkBlock).toBe("62,300,000");
    expect(view.steps).toHaveLength(5);
  });
  it("the old Verify-section link keeps its target but no longer repeats the button's name", async () => {
    const html = await page();
    expect(html).toMatch(/<a[^>]*href="\/judge#drill"[^>]*>Replay it on the Verify page<\/a>/);
    expect(html.match(/>Replay the test run</g)).toHaveLength(2);
  });
});
