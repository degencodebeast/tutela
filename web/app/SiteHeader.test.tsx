import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SiteHeader } from "./SiteHeader";

describe("SiteHeader", () => {
  it("has a slot where a page puts the wallet chip", () => {
    expect(renderToStaticMarkup(<SiteHeader current={null} />)).toContain('id="account-chip-slot"');
  });

  it("has the theme button after the nav, on the nav row, so the first header row does not grow", () => {
    const html = renderToStaticMarkup(<SiteHeader current={null} />);
    expect(html.indexOf('class="t-theme"')).toBeGreaterThan(html.indexOf("</nav>"));
  });
});
