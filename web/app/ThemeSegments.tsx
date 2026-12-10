"use client";

import { useEffect, useState } from "react";
import { appliedTheme, THEME_KEY, type Theme } from "@/lib/theme";

const readApplied = (): Theme => appliedTheme(document.documentElement, window.matchMedia("(prefers-color-scheme: dark)").matches);

/**
 * The start page's Light and Dark buttons. They are the theme switch of the start page and of every app page header: set data-theme on the root and save
 * the choice. Which one looks pressed comes from CSS (the same rule that shows the Base logo), so it is right before any
 * script runs; aria-pressed follows once the page knows the theme.
 */
export function ThemeSegments() {
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => setTheme(readApplied()), []);
  const choose = (next: Theme) => {
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Storage is blocked: the choice still applies until the page closes.
    }
    setTheme(next);
  };
  return (
    <div className="tl-themes" role="group" aria-label="Color theme">
      <button className="tl-tk tl-tk-light" type="button" aria-pressed={theme === "light"} onClick={() => choose("light")}>
        Light
      </button>
      <button className="tl-tk tl-tk-dark" type="button" aria-pressed={theme === "dark"} onClick={() => choose("dark")}>
        Dark
      </button>
    </div>
  );
}
