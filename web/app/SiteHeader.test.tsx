import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SiteHeader } from "./SiteHeader";

describe("SiteHeader", () => {
  it("has a slot where a page puts the wallet chip", () => {
    expect(renderToStaticMarkup(<SiteHeader current={null} />)).toContain('id="account-chip-slot"');
  });
});
