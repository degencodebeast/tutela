import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Loading from "./loading";

describe("health loading file", () => {
  it("renders a status region named Loading health with skeleton bars", async () => {
    const stream = await renderToReadableStream(<Loading />);
    await stream.allReady;
    const html = await new Response(stream).text();
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading health");
    expect(html).toContain("t-skel");
  });
  it("keeps the address form above the skeleton, so the page does not jump when the result arrives", async () => {
    const stream = await renderToReadableStream(<Loading />);
    await stream.allReady;
    const html = await new Response(stream).text();
    expect(html).toContain('class="t-find"');
    expect(html).toContain("Check a loan");
    expect(html.indexOf('class="t-find"')).toBeLessThan(html.indexOf("t-skel"));
  });
  it("repeats no sentence of the page: the form shows without its lines of text, so the sentence is on the page once", async () => {
    const stream = await renderToReadableStream(<Loading />);
    await stream.allReady;
    const html = await new Response(stream).text();
    expect(html).not.toContain("We never list or rank loans.");
    expect(html).not.toContain("See how close");
  });
});
