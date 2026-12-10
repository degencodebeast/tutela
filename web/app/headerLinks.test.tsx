import { existsSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SiteHeader } from "./SiteHeader";

// Every link in the header must reach a page of its own. A path with no page or route file is a link to nowhere.
const hasRoute = (href: string) => {
  const dir = path.join(import.meta.dirname, href === "/" ? "" : href.slice(1));
  return ["page.tsx", "route.ts"].some((f) => existsSync(path.join(dir, f)));
};

describe("the header links", () => {
  const hrefs = [...renderToStaticMarkup(<SiteHeader current={null} />).matchAll(/<a [^>]*href="(\/[^"]*)"/g)].map((m) => m[1] ?? "");
  it("finds the logo and the four pages", () => {
    expect(hrefs).toEqual(["/", "/health", "/loan", "/borrow", "/judge"]);
  });
  for (const href of hrefs) {
    it(`${href} has a page of its own`, () => {
      expect(hasRoute(href)).toBe(true);
    });
  }
});
