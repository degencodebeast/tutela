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
    expect(r).toMatch(/background:\s*var\(--panel\)/);
    expect(r).toMatch(/color:\s*var\(--ink\)/);
    expect(r).not.toMatch(/#[0-9a-f]{3,8}/i);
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

describe("start page", () => {
  it("sits in the design token scope, with the design field and button classes", async () => {
    process.env.TUTELA_CONFIG = "config/tutela.json";
    const html = await renderToStaticMarkup(await StartPage());
    expect(html).toContain('class="tutela"');
    expect(html).toContain("t-find");
    expect(html).toContain("t-btn");
  });
});
