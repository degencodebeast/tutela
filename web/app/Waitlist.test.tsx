import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Waitlist } from "./Waitlist";

const LINK = "https://tally.so/r/Wq7Lm2";

// The pages read the config through readSharedConfig; here it carries a test link.
const wl = vi.hoisted(() => ({ url: "" }));
vi.mock("@/lib/sharedConfig", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sharedConfig")>();
  return { ...actual, readSharedConfig: async () => ({ ...(await actual.readSharedConfig()), waitlistUrl: wl.url }) };
});

async function render(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

afterEach(() => {
  wl.url = "";
  vi.restoreAllMocks();
});

describe("Waitlist section", () => {
  it("shows nothing when the link is empty", async () => {
    expect(await render(<Waitlist url="" />)).toBe("");
  });

  it("shows the exact text and one link", async () => {
    const html = await render(<Waitlist url={LINK} />);
    expect(html).toContain("<h2");
    expect(html).toContain(">Join the waitlist</h2>");
    expect(html).toContain("Tutela repays part of your stock loan on Base before a liquidator takes a bigger piece. Join to try it first.");
    expect(html).toContain("The form opens on Tally, which stores your answers.");
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toMatch(/<a [^>]*>Join the waitlist<\/a>/);
  });

  it("makes the button a plain link that opens in a new tab with no opener", async () => {
    const html = await render(<Waitlist url={LINK} />);
    const anchor = html.match(/<a [^>]*>/)?.[0] ?? "";
    expect(anchor).toContain(`href="${LINK}"`);
    expect(anchor).toContain('target="_blank"');
    expect(anchor).toContain('rel="noopener noreferrer"');
  });

  it("loads nothing from Tally: no script, frame, image, stylesheet or fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const html = await render(<Waitlist url={LINK} />);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(html).not.toMatch(/<(script|iframe|img|link|embed|object|form)\b/i);
    expect(html.match(/tally\.so/g)).toHaveLength(1); // the host appears in the one href only
  });

  it("uses no banned word", async () => {
    const text = (await render(<Waitlist url={LINK} />)).toLowerCase();
    for (const word of ["safe", "guaranteed", "insured", "risk-free", "liquidation-proof", "never liquidated"]) {
      expect(text).not.toContain(word);
    }
  });
});

describe("pages", () => {
  it("start page shows the section when a link is set, and none when empty", async () => {
    const { default: StartPage } = await import("./page");
    wl.url = "";
    expect(await render(await StartPage())).not.toContain("Join the waitlist");
    wl.url = LINK;
    const html = await render(await StartPage());
    expect(html).toContain(`href="${LINK}"`);
    expect(html.indexOf("Check the health of any loan")).toBeLessThan(html.indexOf("Join the waitlist"));
  });

  it("health page shows the section after the content, and none when empty", async () => {
    const { default: HealthPage } = await import("./health/[address]/page");
    const props = { params: Promise.resolve({ address: "word" }) };
    wl.url = "";
    expect(await render(await HealthPage(props))).not.toContain("Join the waitlist");
    wl.url = LINK;
    const html = await render(await HealthPage(props));
    expect(html).toContain(`href="${LINK}"`);
    expect(html.indexOf("That is not a Base address")).toBeLessThan(html.indexOf("Join the waitlist"));
  });

  it("region and terms pages do not use the section", () => {
    for (const file of ["region/route.ts", "terms/page.tsx", "terms/route.ts"]) {
      let source = "";
      try {
        source = readFileSync(path.join(import.meta.dirname, file), "utf8");
      } catch {
        continue;
      }
      expect(source, file).not.toMatch(/waitlist/i);
    }
  });
});
