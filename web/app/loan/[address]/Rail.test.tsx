import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { GuardView } from "@/lib/guardView";
import { Rail } from "./GuardPanel";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

// Only what the rail reads: the rule and the health factor.
const view = (healthFactor: string | null, wad: bigint | null) =>
  ({ rule: { active: false }, healthFactor, healthFactorWad: wad }) as unknown as GuardView;

describe("Rail", () => {
  it("with a loan shows the knob at the health factor", async () => {
    const out = await html(<Rail view={view("1.20", 1_200_000_000_000_000_000n)} />);
    expect(out).toContain('class="knob"');
    expect(out).toContain("health factor now 1.20");
  });
  it("with no debt shows no knob at 1.00 and says there is no debt", async () => {
    const out = await html(<Rail view={view(null, null)} />);
    expect(out).not.toContain('class="knob"');
    expect(out).toContain("no debt");
    expect(out).not.toContain("health factor now none");
  });
});
