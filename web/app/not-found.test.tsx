import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import NotFound from "./not-found";

describe("not-found page", () => {
  const html = renderToStaticMarkup(<NotFound />);
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  it("has the shared header, nav and footer", () => {
    expect(html).toContain("<header");
    expect(html).toContain('aria-label="Pages"');
    expect(html).toContain("<footer");
  });
  it("shows the 404 tag, one heading, one plain sentence and two real links on a plate", () => {
    expect(main).toContain("404");
    expect([...main.matchAll(/<h1/g)]).toHaveLength(1);
    expect(main).toContain("This page does not exist.");
    expect(main).toContain("The link may be old or mistyped.");
    expect(main).toMatch(/<a [^>]*href="\/health"[^>]*>Go to Loan health<\/a>/);
    expect(main).toMatch(/<a [^>]*href="\/loan"[^>]*>Your loan<\/a>/);
    expect([...main.matchAll(/<a /g)]).toHaveLength(2);
    expect(main).toContain("t-panel");
    expect(main).not.toContain("href=\"#\"");
  });
  it("shows no wallet chip: the page knows no wallet", () => {
    expect(main).not.toContain("wallet-chip");
  });
  it("marks no nav item as current", () => {
    expect(html).not.toContain('aria-current="page"');
  });
  it("keeps the footer at the bottom of a short page by filling the window", () => {
    const css = readFileSync(path.join(__dirname, "design.css"), "utf8");
    expect(css).toMatch(/\.tutela \{[^}]*display: flex; flex-direction: column/);
    expect(css).toMatch(/\.t-main \{[^}]*flex: 1/);
  });
});
