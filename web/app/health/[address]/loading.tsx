import { PageFrame } from "../../PageFrame";
import { LoadingAddressForm } from "../LoadingAddressForm";

/** Shown while the health page waits for the loan data. The shape follows the result panel. */
export default function Loading() {
  return (
    <PageFrame current="health">
      <main className="t-main">
        <LoadingAddressForm />
        <section className="t-panel t-skel" role="status" aria-busy="true">
          <p className="t-sr-only">Loading health</p>
          <div className="t-well" aria-hidden="true">
            <span className="t-skel-bar" style={{ width: 110, height: 14, borderRadius: 4 }} />
            <span className="t-skel-bar" style={{ width: "min(320px, 70%)", height: "var(--hf)", borderRadius: 10 }} />
            <span className="t-skel-bar" style={{ width: 160, height: 12, borderRadius: 4 }} />
          </div>
          <span className="t-skel-bar t-skel-bar2" aria-hidden="true" style={{ height: 16, borderRadius: 8 }} />
          <span className="t-skel-bar t-skel-bar2" aria-hidden="true" style={{ width: "min(420px, 100%)", height: 54, borderRadius: 12 }} />
        </section>
      </main>
    </PageFrame>
  );
}
