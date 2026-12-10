import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { UnknownResult } from "./UnknownResult";

const hash = `0x${"ab".repeat(32)}` as const;
const html = (mode: string) =>
  renderToStaticMarkup(<UnknownResult sent={{ hash, provider: { request: async () => null }, step: "main" }} mode={mode} what="The repay was sent." onKnown={() => {}} />);

describe("the notice for a transaction whose result is not known", () => {
  it("says so, keeps the link to the transaction, and never says that it failed", () => {
    const out = html("mainnet");
    expect(out).toContain("The repay was sent. Its result is not known yet. This page keeps looking. Do not send it again before you know.");
    expect(out).toContain(`href="https://basescan.org/tx/${hash}"`);
    expect(out).toContain('role="status"');
    expect(out).not.toMatch(/fail/i);
  });
  it("shows the transaction itself on a copy of Base, which has no explorer", () => {
    expect(html("fork")).toContain(hash);
    expect(html("fork")).not.toContain("href");
  });
});
