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
});
