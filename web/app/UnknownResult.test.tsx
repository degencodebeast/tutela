import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SentTx } from "@/lib/flows";
import { UnknownResult } from "./UnknownResult";

const hash = `0x${"ab".repeat(32)}` as const;
const html = (mode: string, sent: SentTx = { hash, step: "main" }) =>
  renderToStaticMarkup(<UnknownResult sent={sent} at={0} mode={mode} what="The repay" onKnown={() => {}} readAgain={async () => "read"} onUnlock={() => {}} />);

describe("the notice for a transaction whose result is not known", () => {
  it("says so, keeps the link to the transaction, and never says that it failed", () => {
    const out = html("mainnet");
    expect(out).toContain("The repay was sent. Its result is not known yet. This page keeps looking. Do not send it again before you know.");
    expect(out).toContain('role="status"');
    expect(out).not.toMatch(/fail/i);
  });
  it("opens the transaction in a new tab, so this page stays", () => {
    const link = html("mainnet").match(/<a [^>]*>/)?.[0];
    expect(link).toContain(`href="https://basescan.org/tx/${hash}"`);
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
  });
  it("shows the transaction itself on a copy of Base, which has no explorer", () => {
    expect(html("fork")).toContain(hash);
    expect(html("fork")).not.toContain("href");
  });
  it("after a wallet error, with no transaction to look for, says where to look", () => {
    const out = html("mainnet", { hash: null, reason: "Request timed out.", step: "main" });
    expect(out).toContain("Your wallet gave an error: Request timed out. The repay may have been sent. Look in your wallet before you send it again.");
    expect(out).not.toContain("href");
  });
  it("offers the way out", () => {
    expect(html("mainnet")).toContain("If it never runs, for example because you cancelled it, check again to unlock this page.");
    expect(html("mainnet")).toMatch(/<button[^>]*>Check again<\/button>/);
  });
});
