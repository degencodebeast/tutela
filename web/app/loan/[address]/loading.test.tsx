import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Loading from "./loading";
import BorrowLoading from "../../borrow/[address]/loading";

async function html(node: React.ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

// On a fork the page waits up to 30 s for a cold chain read. A server-rendered page shows nothing until it is ready, so
// the route has a loading state that stays on screen for the whole wait.
describe("the loan and borrow routes show a loading state while the chain is read", () => {
  it("the loan route has a status line that says the chain is being read", async () => {
    const out = await html(<Loading />);
    expect(out).toContain('role="status"');
    expect(out).toContain("Reading the chain");
  });
  it("the borrow route has the same", async () => {
    const out = await html(<BorrowLoading />);
    expect(out).toContain('role="status"');
    expect(out).toContain("Reading the chain");
  });
  it("it is a fixed element with no timer: it is still there after 10 s and gone only when the page replaces it", () => {
    const src = readFileSync(path.join(import.meta.dirname, "loading.tsx"), "utf8");
    expect(src).not.toMatch(/setTimeout|setInterval|useEffect|useState/);
  });
});
