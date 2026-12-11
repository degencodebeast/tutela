import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SiteHeader } from "./SiteHeader";

const navLinks = (html: string) =>
  [...(/<nav[\s\S]*<\/nav>/.exec(html)?.[0] ?? "").matchAll(/<a ([^>]*)>([^<]*)<\/a>/g)].map((m) => ({ href: /href="([^"]*)"/.exec(m[1] ?? "")?.[1], current: (m[1] ?? "").includes('aria-current="page"'), label: m[2] }));

describe("SiteHeader", () => {
  it("makes the name a link to the start page", () => {
    expect(renderToStaticMarkup(<SiteHeader current={null} />)).toMatch(/<a [^>]*href="\/"[^>]*>(<img [^>]*alt=""[^>]*\/>){2}Tutela<\/a>/);
  });

  it("holds the site wallet itself, so every page that uses the header has the same wallet control", () => {
    expect(renderToStaticMarkup(<SiteHeader current={null} />)).toContain('data-testid="header-wallet"');
  });

  it("lists Your loan, Borrow, Verify and Check a loan, in that order", () => {
    expect(navLinks(renderToStaticMarkup(<SiteHeader current={null} />)).map((l) => l.label)).toEqual(["Your loan", "Borrow", "Verify", "Check a loan"]);
  });

  it.each([
    ["health", "Check a loan"],
    ["loan", "Your loan"],
    ["borrow", "Borrow"],
    ["judge", "Verify"],
  ] as const)("marks only %s as the current page", (current, label) => {
    const marked = navLinks(renderToStaticMarkup(<SiteHeader current={current} />)).filter((l) => l.current);
    expect(marked.map((l) => l.label)).toEqual([label]);
  });

  it("marks no item when the page is none of the four", () => {
    expect(navLinks(renderToStaticMarkup(<SiteHeader current={null} />)).filter((l) => l.current)).toEqual([]);
  });

  it("sends Your loan to the page that asks for an address when no address is known", () => {
    const links = navLinks(renderToStaticMarkup(<SiteHeader current={null} />));
    expect(links.find((l) => l.label === "Your loan")?.href).toBe("/loan");
    expect(links.map((l) => l.href)).toEqual(["/loan", "/borrow", "/judge", "/health"]);
  });

  it("sends Your loan to that loan when the page knows the address", () => {
    const addr = "0x1234567890abcdef1234567890abcdef12345678";
    const links = navLinks(renderToStaticMarkup(<SiteHeader current="loan" loanAddress={addr} />));
    expect(links.find((l) => l.label === "Your loan")?.href).toBe(`/loan/${addr}`);
  });

  it("puts the Base mark, then the one theme button, then the wallet at the far right, all before the nav", () => {
    const html = renderToStaticMarkup(<SiteHeader current={null} />);
    const base = html.indexOf('class="t-base"');
    const theme = html.indexOf('data-testid="theme-button"');
    const slot = html.indexOf('data-testid="header-wallet"');
    expect(base).toBeGreaterThan(0);
    expect(theme).toBeGreaterThan(base);
    expect(slot).toBeGreaterThan(theme);
    expect(slot).toBeLessThan(html.indexOf("<nav"));
    expect(html).not.toMatch(/>Light<\/button>|>Dark<\/button>|tl-themes/);
    // Both names are in the page; CSS shows the one for the applied theme.
    expect(html).toContain("Switch to dark mode");
    expect(html).toContain("Switch to light mode");
  });
  it("holds the wallet's place before the wallet is known, never with Connect wallet", () => {
    const html = renderToStaticMarkup(<SiteHeader current={null} />);
    expect(html).toContain('data-testid="wallet-wait"');
    expect(html).not.toContain("Connect wallet");
  });
});

describe("header rules in design.css", () => {
  const css = readFileSync(path.join(__dirname, "design.css"), "utf8");
  const rule = (sel: string) => css.split("\n").find((l) => l.startsWith(sel + " {")) ?? "";
  it("makes the theme button 44 by 44 px", () => {
    expect(rule(".t-theme-btn")).toMatch(/width: 44px; height: 44px/);
  });
  it("lines the header, the page and the footer up on one 1328 px column", () => {
    expect(rule(".t-header")).toMatch(/max-width: 1328px; margin: 0 auto/);
    expect(rule(".t-footer-in")).toMatch(/max-width: 1328px; margin: 0 auto/);
  });
  it("starts the first menu item at the logo edge", () => {
    expect(rule(".t-nav")).toMatch(/margin-left: -12px/);
  });
  it("trims the header below 720 px so the taller top row does not push the page down", () => {
    expect(css).toMatch(/\(max-width: 719\.98px\) \{ \.t-header \{ padding-top: 8px; row-gap: 0; \} \}/);
  });
  it("gives the nav the whole second row", () => {
    expect(rule(".t-nav")).toMatch(/flex: 1 1 100%/);
  });
});

describe("narrow header", () => {
  const css = readFileSync(path.join(__dirname, "design.css"), "utf8");
  it("keeps the Base word readable to screen readers while hiding it on narrow screens", () => {
    const html = renderToStaticMarkup(<SiteHeader current={null} />);
    expect(html).toContain('<span class="t-base-word">Base</span>');
    expect(css).toMatch(/@media \(max-width: 479\.98px\) \{[\s\S]*?\.t-base-word \{[^}]*clip: rect\(0 0 0 0\)/);
  });
  it("uses tighter gaps and a smaller chip below 480 px so chip, Base mark and theme button fit one row at 320", () => {
    expect(css).toMatch(/@media \(max-width: 479\.98px\) \{[\s\S]*?\.t-header \{[^}]*column-gap: 8px/);
    expect(css).toMatch(/@media \(max-width: 479\.98px\) \{[\s\S]*?\.t-head-right \{[^}]*gap: 6px/);
    expect(css).toMatch(/@media \(max-width: 479\.98px\) \{[\s\S]*?\.t-chip \{[^}]*font-size: 12px/);
  });
  it("lets the nav shrink and scroll inside itself instead of widening the page", () => {
    expect(css).toMatch(/\.t-nav \{[^}]*overflow-x: auto/);
  });
});

describe("nav at 320 px", () => {
  it("trims the nav item side space below 390 and 360 px so all four items fit without scrolling, with the type at its design size", () => {
    const css = readFileSync(path.join(__dirname, "design.css"), "utf8");
    expect(css).toMatch(/@media \(max-width: 389\.98px\) \{ \.t-nav \{ margin-left: -9px; gap: 2px; \} \.t-nav a \{ padding: 0 9px; \} \}/);
    expect(css).toMatch(/@media \(max-width: 359\.98px\) \{ \.t-nav \{ margin-left: -4px; gap: 0; \} \.t-nav a \{ padding: 0 4px; \}/);
    expect(css).not.toMatch(/\.t-nav a \{[^}]*font-size: (1[0-4]|[0-9])px/);
  });
});

describe("phone rules come after the rules they change", () => {
  const css = readFileSync(path.join(__dirname, "design.css"), "utf8");
  const mediaStart = css.indexOf("@media (max-width: 719.98px) { .t-header { padding-top: 8px");
  const narrowStart = css.indexOf("@media (max-width: 479.98px) {");
  const tinyStart = css.indexOf("@media (max-width: 359.98px)");
  // Same selector, same specificity: the later rule wins, so no plain rule may follow the media rule that overrides it.
  const lastPlain = (sel: string) => css.lastIndexOf(`\n${sel} {`);
  it.each([
    [".t-header", mediaStart],
    [".t-header", narrowStart],
    [".t-head-right", narrowStart],
    [".t-chip", narrowStart],
    [".t-base", narrowStart],
    [".t-nav a", tinyStart],
  ])("the plain %s rule is above the phone rule that overrides it", (sel, start) => {
    expect(start).toBeGreaterThan(0);
    expect(lastPlain(sel)).toBeGreaterThanOrEqual(0);
    expect(lastPlain(sel)).toBeLessThan(start);
  });
});

describe("nav text edge", () => {
  it("keeps the first item's text at the logo edge: the nav's left margin equals the items' side space at each width", () => {
    const css = readFileSync(path.join(__dirname, "design.css"), "utf8");
    expect(css).toMatch(/\(max-width: 389\.98px\) \{ \.t-nav \{ margin-left: -9px; gap: 2px; \} \.t-nav a \{ padding: 0 9px; \}/);
    expect(css).toMatch(/\(max-width: 359\.98px\) \{ \.t-nav \{ margin-left: -4px; gap: 0; \} \.t-nav a \{ padding: 0 4px; \}/);
  });
});

describe("the symbol in the header link", () => {
  const html = renderToStaticMarkup(<SiteHeader current={null} />);
  const link = html.slice(html.indexOf('<a class="t-logo"'), html.indexOf("</a>", html.indexOf('<a class="t-logo"')) + 4);
  it("has a light and a dark symbol with empty alt, so the link is named exactly Tutela", () => {
    expect(link).toContain('src="/assets/tutela-symbol-light.svg"');
    expect(link).toContain('src="/assets/tutela-symbol-dark.svg"');
    expect(link.match(/alt=""/g)).toHaveLength(2);
    expect(link.replace(/<img[^>]*>/g, "").replace(/<[^>]+>/g, "")).toBe("Tutela");
  });
  it("hides the symbol below 360 px", () => {
    const css = readFileSync(path.join(__dirname, "design.css"), "utf8");
    expect(css).toMatch(/@media \(max-width: 359\.98px\) \{ \.tutela \.t-logo-sym \{ display: none !important; \} \}/);
  });
});
