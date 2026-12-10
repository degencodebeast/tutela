import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { ForkLabel } from "../app/ForkLabel";
import StartPage from "../app/page";

const css = readFileSync(path.join(import.meta.dirname, "../app/design.css"), "utf8");
const rule = (selector: string) => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

async function renderToStaticMarkup(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const saved = process.env.TUTELA_CONFIG;
afterEach(() => {
  if (saved === undefined) delete process.env.TUTELA_CONFIG;
  else process.env.TUTELA_CONFIG = saved;
});

describe("fork label", () => {
  it("takes its colors from design tokens, with no hard-coded color", async () => {
    process.env.TUTELA_CONFIG = "config/tutela.json";
    const html = await renderToStaticMarkup((await ForkLabel())!);
    expect(html).not.toMatch(/#[0-9a-f]{3,8}/i);
    expect(html).toContain("t-fork");
    const r = rule(".t-fork");
    expect(r).not.toMatch(/#[0-9a-f]{3,8}/i);
  });

  it("is an inline chip: no fill, 12px ink2 text, 1px ink2 border, radius 4", () => {
    const r = rule(".t-fork");
    expect(r).toMatch(/display:\s*inline-block/);
    expect(r).not.toMatch(/background:\s*var/);
    expect(r).toMatch(/font-size:\s*12px/);
    expect(r).toMatch(/color:\s*var\(--ink2\)/);
    expect(r).toMatch(/border:\s*1px solid var\(--ink2\)/);
    expect(r).toMatch(/border-radius:\s*4px/);
  });
});

describe("disabled button", () => {
  it("is a dashed ink2 outline with no fill", () => {
    const r = css.match(/\.t-cta-btn:disabled,\s*\.t-key:disabled\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(r).toMatch(/border(-color)?:[^;]*dashed[^;]*var\(--ink2\)|border-style:\s*dashed/);
    expect(r).toMatch(/background:\s*transparent/);
    expect(r).toMatch(/color:\s*var\(--ink2\)/);
    expect(r).not.toMatch(/--stopped/);
  });
});

describe("disabled buttons that set their own colors", () => {
  for (const sel of [".t-btn", ".t-banner button"]) {
    it(`${sel} gets the dashed outline, no fill, muted text, not-allowed cursor`, () => {
      const esc = sel.replace(/[.[\]]/g, "\\$&");
      const m = css.match(new RegExp(`(?:^|\\n)[^{}\\n]*${esc}:disabled[^{}]*\\{([^}]*)\\}`));
      const r = m?.[1] ?? "";
      expect(r).toMatch(/background:\s*transparent/);
      const ink = sel === ".t-banner button" ? "--nearInk" : "--ink2";
      expect(r).toMatch(new RegExp(`color:\\s*var\\(${ink}\\)`));
      expect(r).toMatch(new RegExp(`border:\\s*2px dashed var\\(${ink}\\)`));
      expect(r).toMatch(/box-shadow:\s*none/);
      expect(r).toMatch(/cursor:\s*not-allowed/);
    });
  }

  it("switch: a disabled side keeps the switch ink and the pressed side stays distinct", () => {
    const base = rule(".t-switch button");
    const pressed = rule('.t-switch button[aria-pressed="true"]');
    const off = rule(".t-switch button:disabled");
    const onOff = rule('.t-switch button[aria-pressed="true"]:disabled');
    expect(off).toMatch(/cursor:\s*not-allowed/);
    expect(off).not.toMatch(/color:|background:/);
    expect(onOff).not.toMatch(/color:|background:/);
    expect(base).toMatch(/color:\s*#B1B7C3/);
    expect(base).toMatch(/background:\s*transparent/);
    expect(pressed).toMatch(/background:\s*#FFFFFF/);
    expect(onOff).not.toMatch(/dashed/);
    expect(off).toMatch(/dashed/);
    const lum = (hex: string) => {
      const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => { const [x = 0, y = 0] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    for (const slot of ["#0A0B0D", "#000000"]) {
      expect(ratio("#B1B7C3", slot)).toBeGreaterThanOrEqual(4.5);
      expect(ratio("#0A0B0D", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("has no hover change on a disabled control", () => {
    expect(css).not.toMatch(/(t-btn|t-banner button|t-switch button)[^{]*:hover/);
  });
});

describe("start page", () => {
  it("sits in the design token scope, with the start page field and button classes", async () => {
    process.env.TUTELA_CONFIG = "config/tutela.json";
    const html = await renderToStaticMarkup(await StartPage());
    expect(html).toContain('class="tutela tl-root"');
    expect(html).toContain("tl-field");
    expect(html).toContain("tl-btn1");
  });
});
