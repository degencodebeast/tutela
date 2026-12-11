import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { US_LINE } from "@/lib/landing";
import { PageFrame } from "./PageFrame";
import { SiteFooter } from "./SiteFooter";

describe("PageFrame", () => {
  const html = renderToStaticMarkup(
    <PageFrame current="health">
      <main>body</main>
    </PageFrame>,
  );
  it("puts the header, the page and the footer in that order inside one themed wrapper", () => {
    expect(html.indexOf('<div class="tutela"><header')).toBeGreaterThanOrEqual(0);
    expect(html.indexOf("<header")).toBeLessThan(html.indexOf("<main>body</main>"));
    expect(html.indexOf("<main>body</main>")).toBeLessThan(html.indexOf("<footer"));
  });
  it("has a footer that says the page is built on Base, with no second Tutela", () => {
    const footer = html.slice(html.indexOf("<footer"));
    expect(footer).toContain("Built on Base");
    expect(footer).not.toContain("Tutela");
    expect(footer).toContain("base-square-blue.png");
    expect(footer).toContain("base-square-white.png");
  });
  it("carries the landing footer items: Terms, X, and the closed-regions line, and no GitHub link while the address is empty", () => {
    const footer = html.slice(html.indexOf("<footer"));
    expect(footer).toMatch(/<a [^>]*href="\/terms"[^>]*>Terms<\/a>/);
    expect(footer).toMatch(/<a [^>]*href="https:\/\/x\.com\/use_tutela"[^>]*>X<\/a>/);
    expect(footer).toContain(US_LINE);
    expect(footer).not.toContain("GitHub");
  });
  it("shows a GitHub link in the footer when an https address is given", () => {
    const footer = renderToStaticMarkup(<SiteFooter github="https://github.com/example/repo" />);
    expect(footer).toMatch(/<a [^>]*href="https:\/\/github\.com\/example\/repo"[^>]*>GitHub<\/a>/);
  });
  it("is one row: the Base mark, then the links (Docs, Terms, X), then the closed-regions line, in one box", () => {
    const footer = html.slice(html.indexOf("<footer"));
    expect(footer.match(/class="t-footer-in/g)).toHaveLength(1);
    const order = [footer.indexOf("Built on Base"), footer.indexOf(">Terms<"), footer.indexOf(">X<"), footer.indexOf(US_LINE)];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(order[0]).toBeGreaterThan(-1);
    expect(footer).not.toContain("t-footer-more");
    expect(footer).toMatch(/<a [^>]*href="\/docs"[^>]*>Docs<\/a>/);
    expect(footer.indexOf(">Docs<")).toBeLessThan(footer.indexOf(">Terms<"));
    expect(footer.indexOf(">Terms<")).toBeLessThan(footer.indexOf(">X<"));
  });
  it("keeps the footer text in a column that lines up with the page", () => {
    expect(html).toContain('<div class="t-footer-in">');
  });
  it("adds a page class to the wrapper", () => {
    expect(renderToStaticMarkup(<PageFrame current={null} className="t-loan" />)).toContain('class="tutela t-loan"');
  });
});

describe("every built page uses the frame", () => {
  const plain = new Set(["region", "terms", "api"]);
  // The address-form target only redirects; the pages it redirects to carry the frame.
  const redirectOnly = (f: string) => f === path.join(import.meta.dirname, "loan", "page.tsx");
  const pages = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      if (e.isDirectory()) return plain.has(e.name) ? [] : pages(path.join(dir, e.name));
      return e.name === "page.tsx" || e.name === "loading.tsx" || e.name === "NotDeployed.tsx" ? [path.join(dir, e.name)] : [];
    });
  const files = pages(import.meta.dirname).filter((f) => !redirectOnly(f));
  it("finds the pages", () => {
    expect(files.length).toBeGreaterThanOrEqual(10);
  });
  for (const file of files) {
    it(`${path.relative(import.meta.dirname, file)} renders PageFrame and builds no header of its own`, () => {
      const src = readFileSync(file, "utf8");
      expect(src).toMatch(/<PageFrame/);
      expect(src).not.toMatch(/<SiteHeader/);
    });
  }
});
