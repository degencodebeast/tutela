"use client";

import { useEffect, useState } from "react";
import { appliedTheme, otherTheme, THEME_KEY, type Theme } from "@/lib/theme";

const readApplied = (): Theme => appliedTheme(document.documentElement, window.matchMedia("(prefers-color-scheme: dark)").matches);

/**
 * The header's theme button. The first visit follows the device; a click saves light or dark. Both icons are in the
 * markup and the same rule that picks the Base logo shows one of them, so the icon is right before any script runs.
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => setTheme(readApplied()), []);

  const toggle = () => {
    const next = otherTheme(theme ?? readApplied());
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Storage is blocked: the choice still applies until the page closes.
    }
    setTheme(next);
  };

  const label = theme === null ? "Switch color theme" : theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  return (
    <button type="button" className="t-theme" aria-label={label} title={label} onClick={toggle}>
      <svg className="light-only" viewBox="0 0 24 24" width={18} height={18} aria-hidden="true" fill="currentColor">
        <path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a.7.7 0 0 0-.9-.9 10 10 0 1 0 12.9 12.9.7.7 0 0 0-.9-.9Z" />
      </svg>
      <svg className="dark-only" viewBox="0 0 24 24" width={18} height={18} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
        <circle cx="12" cy="12" r="4" fill="currentColor" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </svg>
    </button>
  );
}
