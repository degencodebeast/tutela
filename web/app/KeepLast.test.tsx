import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "./hookHarness";

vi.mock("react", async (importOriginal) => (await import("./hookHarness")).reactWithRuntime(await importOriginal<object>()));
const { KeepLast } = await import("./KeepLast");

const parts = (p: ReturnType<typeof mount>) => (p.tree() as ReactElement<{ children: unknown[] }>).props.children;

describe("KeepLast", () => {
  it("shows the failure alone when there is nothing to keep", () => {
    expect(parts(mount(KeepLast, { failure: "no", empty: "empty", children: null }))).toEqual([null, null, "empty"]);
  });
  it("keeps the last good page, in the same place, when a later read fails", async () => {
    const props = { failure: null as string | null, empty: "empty", children: "panel" as string | null };
    const p = mount(KeepLast, props);
    expect(parts(p)).toEqual([null, "panel", null]);
    Object.assign(props, { failure: "The server is not reachable.", children: null });
    p.render();
    const [notice, kept, empty] = parts(p) as [unknown, unknown, unknown];
    expect(notice).toBeNull(); // a failed read says nothing at first
    expect(kept).toBe("panel");
    expect(empty).toBeNull();
  });
});

describe("KeepLast stays quiet while a read keeps failing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
  });
  afterEach(() => vi.useRealTimers());
  const textOf = (n: unknown): string =>
    Array.isArray(n) ? n.map(textOf).join("") : typeof n === "string" || typeof n === "number" ? String(n) : typeof n === "object" && n !== null && "props" in n ? textOf((n as { props: { children?: unknown } }).props.children) : "";
  const kept = () => {
    const props = { failure: null as string | null, empty: "empty", children: "panel" as string | null };
    const p = mount(KeepLast, props);
    Object.assign(props, { failure: "The loan could not be read.", children: null });
    p.render();
    return p;
  };
  it("shows nothing for the first 30 seconds of failing", async () => {
    const p = kept();
    vi.advanceTimersByTime(29_000);
    await p.settle();
    const [notice] = parts(p) as [unknown, unknown, unknown];
    expect(notice).toBeNull();
  });
  it("then a neutral line with the live count, not an alert", async () => {
    const p = kept();
    vi.advanceTimersByTime(45_000);
    await p.settle();
    const [notice] = parts(p) as [ReactElement<{ role: string; children: unknown }>, unknown, unknown];
    expect(notice.props.role).toBe("status");
    expect(textOf(notice)).toBe("Updating. Last checked 45 seconds ago.");
  });
  it("after two minutes one plain warning, never claiming the loan or the guard still works", async () => {
    const p = kept();
    vi.advanceTimersByTime(121_000);
    await p.settle();
    const [notice] = parts(p) as [ReactElement<{ role: string }>, unknown, unknown];
    expect(notice.props.role).toBe("alert");
    expect(textOf(notice)).toBe("We cannot check your loan right now. Try again in a minute.");
  });
  it("counts from the first failed read, not from the last good page, which may be a long time ago", async () => {
    const props = { failure: null as string | null, empty: "empty", children: "panel" as string | null };
    const p = mount(KeepLast, props);
    vi.advanceTimersByTime(10 * 60_000); // the page was good ten minutes ago
    Object.assign(props, { failure: "The loan could not be read.", children: null });
    p.render();
    await p.settle();
    expect((parts(p) as [unknown])[0]).toBeNull();
    vi.advanceTimersByTime(31_000);
    await p.settle();
    const [notice] = parts(p) as [ReactElement<{ role: string; children: unknown }>, unknown, unknown];
    expect(notice.props.role).toBe("status");
    expect(textOf(notice)).toMatch(/^Updating\. Last checked \d+ seconds ago\.$/);
  });
  it("shows the failure at once when there was never a good read to keep", () => {
    expect(parts(mount(KeepLast, { failure: "no", empty: "empty", children: null }))).toEqual([null, null, "empty"]);
  });
});
