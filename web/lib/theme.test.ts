import { describe, expect, it } from "vitest";
import { appliedTheme, otherTheme, storedTheme, THEME_KEY, themeInitScript } from "./theme";

const store = (value: string | null) => ({ getItem: (k: string) => (k === THEME_KEY ? value : "other") });

describe("storedTheme", () => {
  it("reads light and dark, and nothing else", () => {
    expect(storedTheme(store("light"))).toBe("light");
    expect(storedTheme(store("dark"))).toBe("dark");
    expect(storedTheme(store("system"))).toBeNull();
    expect(storedTheme(store(null))).toBeNull();
    expect(storedTheme(undefined)).toBeNull();
  });
  it("treats a storage that throws as no choice", () => {
    expect(storedTheme({ getItem: () => { throw new Error("blocked"); } })).toBeNull();
  });
});

describe("appliedTheme and otherTheme", () => {
  it("uses data-theme when it is set, else the device setting", () => {
    expect(appliedTheme({ getAttribute: () => "light" }, true)).toBe("light");
    expect(appliedTheme({ getAttribute: () => "dark" }, false)).toBe("dark");
    expect(appliedTheme({ getAttribute: () => null }, true)).toBe("dark");
    expect(appliedTheme({ getAttribute: () => null }, false)).toBe("light");
  });
  it("flips the theme", () => {
    expect(otherTheme("light")).toBe("dark");
    expect(otherTheme("dark")).toBe("light");
  });
});

describe("themeInitScript (runs in the head before the first paint)", () => {
  const run = (value: string | "throw" | null) => {
    const attrs: Record<string, string> = {};
    const document = { documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) } };
    const localStorage = { getItem: (k: string) => { if (value === "throw") throw new Error("blocked"); return k === THEME_KEY ? value : null; } };
    new Function("document", "localStorage", themeInitScript)(document, localStorage);
    return attrs;
  };
  it("sets data-theme from the saved choice, light or dark", () => {
    expect(run("dark")).toEqual({ "data-theme": "dark" });
    expect(run("light")).toEqual({ "data-theme": "light" });
  });
  it("sets nothing with no choice, a bad value or blocked storage, so the device setting applies", () => {
    expect(run(null)).toEqual({});
    expect(run("purple")).toEqual({});
    expect(run("throw")).toEqual({});
  });
});
