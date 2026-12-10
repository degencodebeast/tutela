"use client";

import { useState } from "react";
import type { DrillView } from "@/lib/drillView";

/** Replays the recorded drill one step at a time. It reads the recording only; it sends nothing and calls no chain. The receipt is the last step, so a link can ask to open there. */
export function DrillReplay({ view, startAtReceipt = false }: { view: DrillView; startAtReceipt?: boolean }) {
  const [at, setAt] = useState(startAtReceipt ? Math.max(view.steps.length - 1, 0) : 0);
  const step = view.steps[at];
  const last = at === view.steps.length - 1;
  if (!step) return null;
  return (
    <section aria-labelledby="drill" className="t-judge-sec">
      <h2 id="drill">Replay the drill</h2>
      <p className="t-note">{view.label}</p>
      <div className="t-judge-drill" role="group" aria-label="Drill step">
        <p>
          <strong>{`Step ${at + 1} of ${view.steps.length}`}</strong>
          : {step.name}
        </p>
        <dl>
          <dt>Block</dt>
          <dd>{step.block}</dd>
          <dt>Health factor</dt>
          <dd>{step.healthFactor}</dd>
          <dt>Oracle price</dt>
          <dd>{step.oraclePrice} USD</dd>
        </dl>
        {step.note ? <p className="t-note">{step.note}</p> : null}
        {last ? (
          <dl>
            {view.receipt.map((r) => (
              <div key={r.label}>
                <dt>{r.label}</dt>
                <dd>{r.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        <button type="button" className="t-btn" disabled={last} onClick={() => setAt(at + 1)}>
          Next step
        </button>{" "}
        <button type="button" className="t-btn" disabled={at === 0} onClick={() => setAt(0)}>
          Start again
        </button>
      </div>
      {view.mainnetReceipt ? (
        <p>
          Real mainnet protect receipt (builder test): <a href={view.mainnetReceipt.href}>{view.mainnetReceipt.hash}</a>
        </p>
      ) : null}
    </section>
  );
}
