"use client";

import { appliedTheme, otherTheme, THEME_KEY } from "@/lib/theme";

/**
 * The theme switch of the start page and of every app page header: one 44 px button. In light mode it shows a moon and is named
 * "Switch to dark mode"; in dark mode a sun and "Switch to light mode" (each icon carries its name). Which one shows comes from CSS (the same rule as the
 * Base logo), so both are right before any script runs and nothing moves when the theme changes.
 */
export function ThemeButton() {
  const toggle = () => {
    const root = document.documentElement;
    const next = otherTheme(appliedTheme(root, window.matchMedia("(prefers-color-scheme: dark)").matches));
    root.setAttribute("data-theme", next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Storage is blocked: the choice still applies until the page closes.
    }
  };
  return (
    <button type="button" className="t-theme-btn" data-testid="theme-button" onClick={toggle}>
      <span className="t-when-light">
        <svg viewBox="0 0 24 24" width="20" height="20" role="img" aria-label="Switch to dark mode" focusable="false">
          <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" fill="currentColor" />
        </svg>
      </span>
      <span className="t-when-dark">
        <svg viewBox="0 0 24 24" width="20" height="20" role="img" aria-label="Switch to light mode" focusable="false">
          <circle cx="12" cy="12" r="4.5" fill="currentColor" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </span>
    </button>
  );
}
