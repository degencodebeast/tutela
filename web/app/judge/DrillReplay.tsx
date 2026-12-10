"use client";

import { useEffect, useRef, useState } from "react";
import type { DrillView } from "@/lib/drillView";

const Screws = () => (
  <>
    <span aria-hidden="true" className="tv-screw tv-s1" />
    <span aria-hidden="true" className="tv-screw tv-s2" />
    <span aria-hidden="true" className="tv-screw tv-s3" />
    <span aria-hidden="true" className="tv-screw tv-s4" />
  </>
);

/**
 * The test run: a recording of the same price fall on a copy of Base, stepped one screen at a time. The button opens the replay.
 * It reads the recording only; it sends nothing and calls no chain.
 */
export function DrillReplay({ view, initiallyOpen = false, startAtReceipt = false }: { view: DrillView; initiallyOpen?: boolean; startAtReceipt?: boolean }) {
  // The receipt is the last step, so a link (/judge?drill=receipt) opens the replay there.
  const [open, setOpen] = useState(initiallyOpen || startAtReceipt);
  const [at, setAt] = useState(startAtReceipt ? Math.max(view.steps.length - 1, 0) : 0);
  const stepsRef = useRef<HTMLDivElement>(null);
  const opened = useRef(initiallyOpen || startAtReceipt);
  useEffect(() => {
    // Opening by the button moves the focus to the steps, so a keyboard user lands where the replay is.
    if (open && !opened.current) stepsRef.current?.focus();
    opened.current = open;
  }, [open]);
  const step = view.steps[at];
  const last = at === view.steps.length - 1;
  return (
    <section id="drill" aria-labelledby="v4" className="tv-sec">
      <h2 id="v4" className="tv-h2">
        Replay the test run
      </h2>
      <div className="tv-plate tv-drill">
        <Screws />
        <p className="tv-p">The test run is a recording of that same price fall on a copy of Base, with the guard on. Step through our recorded test.</p>
        {open ? null : (
          <button type="button" className="tv-btn1" aria-expanded="false" aria-controls="drill-steps" onClick={() => setOpen(true)}>
            Replay the test run
          </button>
        )}
      </div>
      {open && step ? (
        <div id="drill-steps" ref={stepsRef} tabIndex={-1} className="tv-plate tv-steps2" role="group" aria-label="Test run step">
          <Screws />
          <span className="tv-tag">{view.label}</span>
          <p className="tv-stepline">
            <strong>{`Step ${at + 1} of ${view.steps.length}`}</strong>
            {`: ${step.name}`}
          </p>
          <dl className="tv-dl">
            <dt>Block</dt>
            <dd>{step.block}</dd>
            <dt>Health factor</dt>
            <dd>{step.healthFactor}</dd>
            <dt>Oracle price</dt>
            <dd>{step.oraclePrice} USD</dd>
          </dl>
          {step.note ? <p className="tv-small">{step.note}</p> : null}
          {last ? (
            <dl className="tv-dl">
              {view.receipt.map((r) => (
                <div key={r.label}>
                  <dt>{r.label}</dt>
                  <dd>{r.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          <div className="tv-btns">
            <button type="button" className="tv-btn2" disabled={last} onClick={() => setAt(at + 1)}>
              Next step
            </button>
            <button type="button" className="tv-btn2" disabled={at === 0} onClick={() => setAt(0)}>
              Start again
            </button>
          </div>
        </div>
      ) : null}
      {view.mainnetReceipt ? (
        <p className="tv-small">
          Mainnet protect (builder test): <a href={view.mainnetReceipt.href}>{view.mainnetReceipt.hash}</a>
        </p>
      ) : (
        <p className="tv-small">Mainnet protect: not yet. The guard is deployed on Base, and no protect has run there.</p>
      )}
    </section>
  );
}
