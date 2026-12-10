import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GuardUnreadable } from "./GuardUnreadable";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

describe("the loan page when the guard could not be read", () => {
  it("says so and keeps the Liquidated panel and the line under it", async () => {
    const out = await html(<GuardUnreadable message="The server is not reachable." liquidated={<p data-testid="liquidated">Liquidated</p>} line={<p>Protect line</p>} />);
    expect(out).toContain("The server is not reachable.");
    expect(out).toContain('data-testid="liquidated"');
    expect(out).toContain("Protect line");
  });
  it("works with no liquidation", async () => {
    const out = await html(<GuardUnreadable message="x" liquidated={null} line={null} />);
    expect(out).not.toContain("liquidated");
  });
});
