import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SentTx } from "@/lib/flows";
import { find, mount, reactWithRuntime } from "./hookHarness";

const hooks = vi.hoisted(() => ({ fake: false }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const fake = reactWithRuntime(actual) as Record<string, unknown>;
  const pick = (name: string) => (...a: unknown[]) => ((hooks.fake ? fake : actual)[name] as (...a: unknown[]) => unknown)(...a);
  return { ...actual, useState: pick("useState"), useEffect: pick("useEffect"), useRef: pick("useRef"), useCallback: pick("useCallback") };
});
const { UnknownResult } = await import("./UnknownResult");

const hash = `0x${"ab".repeat(32)}` as const;
const html = (mode: string, sent: SentTx = { hash, step: "main" }, twice: string | null = null) =>
  renderToStaticMarkup(<UnknownResult sent={sent} at={0} chainId={8453} twice={twice} mode={mode} what="The repay" onKnown={() => {}} readAgain={async () => "read"} onUnlock={() => {}} />);

describe("the notice for a transaction whose result is not known", () => {
  it("says so, keeps the link to the transaction, and never says that it failed", () => {
    const out = html("mainnet");
    expect(out).toContain("The repay was sent, but we don&#x27;t know the result yet. We&#x27;ll keep checking. Don&#x27;t send it again yet.");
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
    expect(out).toContain("Your wallet didn&#x27;t confirm this. Request timed out. The repay may still have been sent, so check your wallet before you try again.");
    expect(out).not.toContain("href");
  });
  it("what only lowers risk can be unlocked at once, with a warning", () => {
    const out = html("mainnet");
    expect(out).toContain("If you cancelled it, you can unlock this page. Be careful: if you send it again and the first one goes through too, both will count.");
    expect(out).toMatch(/<button[^>]*>Check again<\/button>/);
    expect(out).toMatch(/<button[^>]*>Unlock now<\/button>/);
  });
  it("a borrow or a withdrawal cannot", () => {
    const out = html("mainnet", undefined, "borrow twice");
    expect(out).toContain("check again to unlock this page.");
    expect(out).not.toContain("Unlock now");
  });
});

/** Every element under a node, for the notice's buttons. */
function buttons(n: unknown): { label: string; press: () => unknown }[] {
  if (Array.isArray(n)) return n.flatMap(buttons);
  if (typeof n !== "object" || n === null || !("props" in n)) return [];
  const props = n.props as { children?: unknown; onClick?: () => unknown };
  return props.onClick ? [{ label: String(props.children), press: props.onClick }] : buttons(props.children);
}

describe("a borrow that could not be checked", () => {
  it("stays locked when its hash is gone but the loan moved", async () => {
    hooks.fake = true;
    const request = async ({ method }: { method: string }) => (method === "eth_chainId" ? "0x2105" : null);
    vi.stubGlobal("window", { ethereum: { request } });
    const onUnlock = vi.fn();
    const p = mount(UnknownResult, { sent: { hash, step: "main" }, at: 0, chainId: 8453, mode: "mainnet", what: "The borrow", twice: "borrow twice", onKnown: () => {}, readAgain: async () => "read" as const, onUnlock });
    await buttons(p.tree()).find((b) => b.label === "Check again")!.press();
    await p.settle();
    expect(onUnlock).not.toHaveBeenCalled();
    expect(buttons(p.tree()).map((b) => b.label)).toContain("Send anyway");
    p.unmount();
    hooks.fake = false;
    vi.unstubAllGlobals();
  });
  it("is unlocked only after the risk is named and accepted", async () => {
    hooks.fake = true;
    vi.stubGlobal("window", {}); // no wallet to look with
    const onUnlock = vi.fn();
    const p = mount(UnknownResult, { sent: { hash, step: "main" }, at: 0, chainId: 8453, mode: "mainnet", what: "The borrow", twice: "borrow twice", onKnown: () => {}, readAgain: async () => "read" as const, onUnlock });
    const press = async (label: string) => {
      await buttons(p.tree()).find((b) => b.label === label)!.press();
      await p.settle();
    };
    const labels = () => buttons(p.tree()).map((b) => b.label);
    expect(labels()).toEqual(["Check again"]);
    await press("Check again");
    expect(find(p.tree(), (x) => x["data-testid"] === "result-locked").props.children).toBe("We couldn't check if it went through, so this page stays locked.");
    expect(onUnlock).not.toHaveBeenCalled();
    await press("Send anyway");
    expect(onUnlock).not.toHaveBeenCalled();
    expect(find(p.tree(), (x) => x["data-testid"] === "result-risk").props.children).toBe("If the first one goes through too, you'll borrow twice. Check your wallet first.");
    await press("Unlock anyway");
    expect(onUnlock).toHaveBeenCalledWith(false);
    p.unmount();
    hooks.fake = false;
    vi.unstubAllGlobals();
  });
});
