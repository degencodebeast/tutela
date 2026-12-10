import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import NotFound from "./not-found";

describe("not-found page", () => {
  const html = renderToStaticMarkup(<NotFound />);
  it("has the shared header, nav and footer", () => {
    expect(html).toContain("<header");
    expect(html).toContain('aria-label="Pages"');
    expect(html).toContain("<footer");
  });
  it("says in one sentence that the page is missing and offers one link to check a loan", () => {
    const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
    expect(main).toContain("This page does not exist.");
    expect([...main.matchAll(/<a /g)]).toHaveLength(1);
    expect(main).toMatch(/<a [^>]*href="\/health"[^>]*>Check a loan<\/a>/);
  });
  it("marks no nav item as current", () => {
    expect(html).not.toContain('aria-current="page"');
  });
});
