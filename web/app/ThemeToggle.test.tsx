import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { find, mount } from "./hookHarness";
import { THEME_KEY } from "@/lib/theme";

vi.mock("react", async (importOriginal) => (await import("./hookHarness")).reactWithRuntime(await importOriginal<object>()));
const { ThemeToggle } = await import("./ThemeToggle");

describe("ThemeToggle", () => {
  const attrs: Record<string, string> = {};
  const saved: Record<string, string> = {};
  let prefersDark = false;
  beforeEach(() => {
    for (const k of Object.keys(attrs)) delete attrs[k];
    for (const k of Object.keys(saved)) delete saved[k];
    prefersDark = false;
    vi.stubGlobal("document", {
      documentElement: { getAttribute: (k: string) => attrs[k] ?? null, setAttribute: (k: string, v: string) => (attrs[k] = v) },
    });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: prefersDark }) });
    vi.stubGlobal("localStorage", { getItem: (k: string) => saved[k] ?? null, setItem: (k: string, v: string) => (saved[k] = v) });
  });
  afterEach(() => vi.unstubAllGlobals());

  const button = (panel: ReturnType<typeof mount>) => find(panel.tree(), (_p, t) => t === "button").props as { "aria-label": string; onClick: () => void };

  it("renders a keyboard-reachable button with both icons and a name before it knows the theme", () => {
    const tree = mount(ThemeToggle, {}).tree();
    const props = find(tree, (_p, t) => t === "button").props as { type: string; tabIndex?: number; "aria-label": string };
    expect(props.type).toBe("button");
    expect(props.tabIndex).toBeUndefined();
    expect(props["aria-label"]).toBe("Switch color theme");
    expect(find(tree, (p) => p.className === "light-only")).toBeTruthy();
    expect(find(tree, (p) => p.className === "dark-only")).toBeTruthy();
  });

  it("follows the device when nothing is saved: dark device offers light mode", async () => {
    prefersDark = true;
    const panel = mount(ThemeToggle, {});
    await panel.settle();
    expect(button(panel)["aria-label"]).toBe("Switch to light mode");
  });

  it("toggles both ways, sets data-theme and saves the choice", async () => {
    const panel = mount(ThemeToggle, {});
    await panel.settle();
    expect(button(panel)["aria-label"]).toBe("Switch to dark mode");
    button(panel).onClick();
    await panel.settle();
    expect(attrs["data-theme"]).toBe("dark");
    expect(saved[THEME_KEY]).toBe("dark");
    expect(button(panel)["aria-label"]).toBe("Switch to light mode");
    button(panel).onClick();
    await panel.settle();
    expect(attrs["data-theme"]).toBe("light");
    expect(saved[THEME_KEY]).toBe("light");
    expect(button(panel)["aria-label"]).toBe("Switch to dark mode");
  });

  it("starts from the theme the head script set, not the device", async () => {
    prefersDark = true;
    attrs["data-theme"] = "light";
    const panel = mount(ThemeToggle, {});
    await panel.settle();
    expect(button(panel)["aria-label"]).toBe("Switch to dark mode");
  });

  it("still switches when storage is blocked", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new Error("blocked"); } });
    const panel = mount(ThemeToggle, {});
    await panel.settle();
    button(panel).onClick();
    await panel.settle();
    expect(attrs["data-theme"]).toBe("dark");
  });
});
