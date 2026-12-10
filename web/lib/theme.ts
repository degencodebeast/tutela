export type Theme = "light" | "dark";

/** The localStorage key that holds the visitor's saved choice. With no value, the page follows the device. */
export const THEME_KEY = "tutela-theme";

export function storedTheme(storage: Pick<Storage, "getItem"> | undefined): Theme | null {
  try {
    const value = storage?.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

/** The theme on screen: the data-theme choice if the root has one, else the device setting. */
export function appliedTheme(root: Pick<Element, "getAttribute">, prefersDark: boolean): Theme {
  const set = root.getAttribute("data-theme");
  if (set === "light" || set === "dark") return set;
  return prefersDark ? "dark" : "light";
}

export const otherTheme = (theme: Theme): Theme => (theme === "dark" ? "light" : "dark");

/**
 * Runs inline in the head, so data-theme is set before the first paint. Without a saved choice it sets nothing and
 * the device setting applies through the media query. Keep it plain ES5 and keep the key in step with THEME_KEY.
 */
export const themeInitScript = `try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;
