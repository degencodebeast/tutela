import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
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
    const [alert, kept, empty] = parts(p) as [ReactElement<{ role: string }>, unknown, unknown];
    expect(alert.props.role).toBe("alert");
    expect(kept).toBe("panel");
    expect(empty).toBeNull();
  });
});
