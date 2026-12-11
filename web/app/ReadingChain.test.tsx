import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReadingChain } from "./ReadingChain";

async function html(node: React.ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const here = import.meta.dirname;
const pages = { loan: path.join(here, "loan/[address]/page.tsx"), borrow: path.join(here, "borrow/[address]/page.tsx") };

describe("the loan and borrow pages show a loading state while the chain is read", () => {
  it("is a status line that says the chain is being read", async () => {
    const out = await html(<ReadingChain />);
    expect(out).toContain('role="status"');
    expect(out).toContain("Loading the loan. This can take a few seconds.");
  });
  it("has no timer: it is still there after 10 s and gone only when the page replaces it", () => {
    expect(readFileSync(path.join(here, "ReadingChain.tsx"), "utf8")).not.toMatch(/setTimeout|setInterval|useEffect|useState/);
  });
  for (const [name, file] of Object.entries(pages)) {
    it(`the ${name} page checks the address before the loading boundary, so a bad address answers 404`, () => {
      const src = readFileSync(file, "utf8");
      expect(src).toMatch(/<Suspense fallback=\{<ReadingChain \/>\}>\s*<Body/);
      expect(src.indexOf("notFound()")).toBeGreaterThan(-1);
      expect(src.indexOf("notFound()")).toBeLessThan(src.indexOf("<Suspense"));
    });
  }
  it("no loading.tsx file wraps the whole route (it would answer 200 for a bad address)", () => {
    for (const file of Object.values(pages)) {
      expect(() => readFileSync(path.join(path.dirname(file), "loading.tsx"))).toThrow();
    }
  });
});
