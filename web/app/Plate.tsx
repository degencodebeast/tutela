import type { ReactNode } from "react";

/** The design's plate with its four corner screws, for a page whose content is one centered column of text and buttons. */
export function Plate({ label, hydrated, children }: { label?: string; hydrated?: boolean; children: ReactNode }) {
  return (
    <section className="t-panel t-plate" aria-label={label} data-hydrated={hydrated}>
      <span className="screw tl" aria-hidden="true" />
      <span className="screw tr" aria-hidden="true" />
      <span className="screw bl" aria-hidden="true" />
      <span className="screw br" aria-hidden="true" />
      <div className="t-center">{children}</div>
    </section>
  );
}
