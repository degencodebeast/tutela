const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Scrolls to the guard setup form and gives its heading the focus. Shared by every "Turn on the guard" that leads to the form. */
export function toSetup() {
  const target = typeof document === "undefined" ? null : document.getElementById("guard-setup");
  if (!target) return;
  target.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
  target.focus({ preventScroll: true });
}
