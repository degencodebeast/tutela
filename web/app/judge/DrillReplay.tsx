"use client";

import { useEffect, useRef, useState } from "react";
import type { DrillStep, DrillView } from "@/lib/drillView";
import "./verify.css";

const STEP_MS = 1500;

const Screws = () => (
  <>
    <span aria-hidden="true" className="tv-screw tv-s1" />
    <span aria-hidden="true" className="tv-screw tv-s2" />
    <span aria-hidden="true" className="tv-screw tv-s3" />
    <span aria-hidden="true" className="tv-screw tv-s4" />
  </>
);

const STATUS_CLASS = { healthy: ["tv-st-ok", "tv-i-ok"], near: ["tv-st-near", "tv-i-near"], under: ["tv-st-under", "tv-i-under"] } as const;

const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The rail of the loan page (design.css): the recorded trigger and target, and the knob at the recorded health factor of the step. */
function DrillRail({ step, rule }: { step: DrillStep; rule: DrillView["rule"] }) {
  return (
    <div
      className="t-rail"
      role="img"
      aria-label={`Rail from 1.00 to 1.60. Liquidation at 1.00. Trigger at ${rule.trigger}, target at ${rule.target}, health factor ${step.healthFactor}.`}
    >
      <span className="lbl" style={{ left: `${rule.targetPercent}%`, top: 0 }}>
        {`target ${rule.target}`}
      </span>
      <span className="tmark" style={{ left: `${rule.targetPercent}%` }} aria-hidden="true" />
      <div className="slot">
        <span className="hatch" style={{ width: `${rule.triggerPercent}%` }} />
      </div>
      <span className="trip" style={{ left: `${rule.triggerPercent}%` }} aria-hidden="true" />
      <span className="knob" style={{ left: `${step.railPercent}%` }} aria-hidden="true" />
      <span className="end" style={{ left: 0 }}>
        1.00
      </span>
      <span className="lbl" style={{ left: `${rule.triggerPercent}%`, top: 58 }}>
        {`trigger ${rule.trigger}`}
      </span>
      <span className="end" style={{ right: 0 }}>
        1.60
      </span>
    </div>
  );
}

/** The plot keeps 6% clear at each side, so the end dots stay inside the box. Layout only: the recorded values are unchanged. */
const plotX = (x: number) => 6 + x * 0.88;

/** The stock price, drawn forward from the recorded price of each step up to the shown one. Nothing is drawn between two recorded prices but the line that joins them. */
function PriceChart({ points, at }: { points: DrillView["chart"]["points"]; at: number }) {
  const shown = points.slice(0, at + 1);
  return (
    <div className="tv-chart" aria-hidden="true">
      <div className="tv-chartIn">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <polyline points={shown.map((p) => `${plotX(p.x)},${p.y}`).join(" ")} fill="none" stroke="var(--ink)" strokeWidth="4" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {shown.map((p, i) => (
        <span key={i} className={i === at ? "tv-pdot tv-pdot-now" : "tv-pdot"} style={{ left: `${plotX(p.x)}%`, top: `${p.y}%` }} />
      ))}
      </div>
    </div>
  );
}

/** A picture of the On and Off keys at the recorded state. It is not a control. */
function GuardSwitch({ on }: { on: boolean }) {
  return (
    <div className="tv-sw" role="img" aria-label={`Guard switch: ${on ? "on" : "off"}`}>
      <span className={on ? "tv-key tv-key-on" : "tv-key"}>On</span>
      <span className={on ? "tv-key" : "tv-key tv-key-on"}>Off</span>
    </div>
  );
}

function SecondCase({ name, outcome, blue }: { name: string; outcome: { hf: string; liquidated: boolean }; blue: boolean }) {
  const [cls, icon, word] = outcome.liquidated ? ["tv-st-under", "tv-i-under", "Liquidated"] : ["tv-st-ok", "tv-i-ok", "Still open"];
  return (
    <div className="tv-plate tv-case">
      <Screws />
      <strong>{name}</strong>
      <div className="tv-well">
        <span className="tv-lbl">Health factor</span>
        <div className="tv-hfRow">
          <span className={blue ? "tv-hf tv-blue" : "tv-hf"}>{outcome.hf}</span>
          <span className={`tv-st ${cls}`}>
            <span aria-hidden="true" className={icon} />
            {word}
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * The test run: a recording of the same price fall on a copy of Base, stepped one screen at a time. The button opens the replay and it
 * plays on its own, one step about every 1.5 seconds. It reads the recording only; it sends nothing and calls no chain.
 */
export function DrillReplay({
  view,
  initiallyOpen = false,
  startAtReceipt = false,
  sectionClassName = "tv-sec",
  headingClassName = "tv-h2",
}: {
  view: DrillView;
  initiallyOpen?: boolean;
  startAtReceipt?: boolean;
  /** The Verify page and the start page each give the section and its heading their own page classes; the words and the steps are the same. */
  sectionClassName?: string;
  headingClassName?: string;
}) {
  const lastAt = Math.max(view.steps.length - 1, 0);
  // The receipt is the last step, so a link (/judge?drill=receipt) opens the replay there.
  const [open, setOpen] = useState(initiallyOpen || startAtReceipt);
  const [at, setAt] = useState(startAtReceipt ? lastAt : 0);
  const [playing, setPlaying] = useState(false);
  const stepsRef = useRef<HTMLDivElement>(null);
  const opened = useRef(initiallyOpen || startAtReceipt);
  const refocus = useRef(false);
  useEffect(() => {
    // Opening by the button moves the focus to the steps, so a keyboard user lands where the replay is.
    if (open && !opened.current) stepsRef.current?.focus();
    opened.current = open;
  }, [open]);
  useEffect(() => {
    // A key that turns itself off (Next step at the receipt, Start again) would drop the focus to the page: the steps take it.
    if (refocus.current) stepsRef.current?.focus();
    refocus.current = false;
  }, [at]);
  useEffect(() => {
    if (!playing) return;
    if (at >= lastAt) {
      setPlaying(false);
      return;
    }
    const id = setTimeout(() => {
      // When the self-play ends on the last step, the keys that turn off must not take the focus with them.
      if (at + 1 === lastAt && typeof document !== "undefined" && stepsRef.current?.contains(document.activeElement)) refocus.current = true;
      setAt(at + 1);
    }, STEP_MS);
    return () => clearTimeout(id);
  }, [playing, at, lastAt]);
  const step = view.steps[at];
  const last = at === lastAt;
  const [statusClass, statusIcon] = step ? STATUS_CLASS[step.status.key] : STATUS_CLASS.healthy;
  return (
    <section id="drill" aria-labelledby="v4" className={sectionClassName}>
      <h2 id="v4" className={headingClassName}>
        Replay the test run
      </h2>
      <div className="tv-plate tv-drill">
        <Screws />
        <p className="tv-p">The test run is a recording of one price fall of 15% on a copy of Base, with the guard on. Step through our recorded test.</p>
        {open ? null : (
          <button
            type="button"
            className="tv-btn1"
            aria-expanded="false"
            aria-controls="drill-steps"
            onClick={() => {
              setOpen(true);
              // A reader who asked for less motion sees the final state at once and steps back by hand.
              if (reducedMotion()) setAt(lastAt);
              else setPlaying(true);
            }}
          >
            Replay the test run
          </button>
        )}
      </div>
      {open && step ? (
        <div id="drill-steps" ref={stepsRef} tabIndex={-1} className="tv-plate tv-steps2" role="group" aria-label="Test run step">
          <Screws />
          <div className="tv-runTop">
            <span className="tv-tag">{view.label}</span>
            <small className="tv-small">{`Copy of Base at block ${view.forkBlock}`}</small>
          </div>
          <ol className="tv-tl" aria-label="Steps of the test run">
            {view.steps.map((s, i) => (
              <li key={s.name} className={i === at ? "tv-tlNow" : i < at ? "tv-tlDone" : undefined} aria-current={i === at ? "step" : undefined}>
                <span aria-hidden="true" className={i === at ? "tv-dot tv-dot-now" : i < at ? "tv-dot tv-dot-done" : "tv-dot"} />
                <span className="tv-tlName">{s.title}</span>
              </li>
            ))}
          </ol>
          <p className="tv-stepline">
            <strong>{`Step ${at + 1} of ${view.steps.length}`}</strong>
            {`: ${step.title}`}
          </p>
          <div className="tv-runGrid">
            <div className="tv-well tv-wHf">
              <div className="tv-row">
                <span className="tv-lbl">Health factor</span>
                <small className="tv-small">{`Block ${step.blockText}`}</small>
              </div>
              <div className="tv-hfRow">
                <span className={step.status.key === "healthy" ? "tv-hf tv-blue" : "tv-hf"}>{step.healthFactor}</span>
                <span className={`tv-st ${statusClass}`}>
                  <span aria-hidden="true" className={statusIcon} />
                  {step.status.word}
                </span>
              </div>
              <DrillRail step={step} rule={view.rule} />
            </div>
            <div className="tv-well">
              <div className="tv-row">
                <span className="tv-lbl">Stock price</span>
                <span className="tv-price">{`${step.oraclePrice} USD`}</span>
              </div>
              <PriceChart points={view.chart.points} at={at} />
            </div>
            <div className="tv-well tv-wGuard">
              <span className="tv-lbl">Guard switch</span>
              <GuardSwitch on={step.guard === "on"} />
            </div>
          </div>
          {step.note ? <p className="tv-small">{step.note}</p> : null}
          {last ? (
            <article aria-label="Protect receipt" className="t-rcard">
              <div className="t-rcard-head">
                <strong>Protect receipt</strong>
                <span className="t-rcard-tag">replay on a copy of Base</span>
              </div>
              <div className="t-rcard-body">
                <div className="t-rcard-hf">
                  <div className="before">
                    <span>Health factor before</span>
                    <span className="n">{view.receiptHf.before}</span>
                  </div>
                  <div className="after">
                    <span>Health factor after</span>
                    <span className="n">{view.receiptHf.after}</span>
                  </div>
                </div>
                <dl className="t-rcard-fields">
                  {view.receipt.map((r) => (
                    <div key={r.label}>
                      <dt>{r.label}</dt>
                      <dd>{r.value}</dd>
                    </div>
                  ))}
                </dl>
                <details className="tv-full">
                  <summary>See a full receipt</summary>
                  <dl className="t-rcard-fields">
                    {view.fullReceipt.map((r) => (
                      <div key={r.label}>
                        <dt>{r.label}</dt>
                        <dd>{r.value}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              </div>
            </article>
          ) : null}
          <div className="tv-btns">
            <button
              type="button"
              className="tv-btn2"
              disabled={last}
              onClick={() => {
                refocus.current = at + 1 === lastAt;
                setPlaying(false);
                setAt(at + 1);
              }}
            >
              Next step
            </button>
            <button type="button" className="tv-btn2" disabled={last} onClick={() => setPlaying(!playing)}>
              {playing ? "Pause" : "Play"}
            </button>
            <button
              type="button"
              className="tv-btn2"
              disabled={at === 0}
              onClick={() => {
                refocus.current = true;
                setAt(0);
                setPlaying(!reducedMotion());
              }}
            >
              Start again
            </button>
          </div>
        </div>
      ) : null}
      {open && step ? (
        <p className="tv-sr" aria-live="polite">
          {`Showing ${at + 1} of ${view.steps.length}, ${step.title}. Health factor ${step.healthFactor}, ${step.status.word}.`}
        </p>
      ) : null}
      <div className="tv-second">
        <h3 className="tv-h3">Same fall, two copies of one loan</h3>
        <p className="tv-p">A second recorded run: two 15% falls on two copies of one loan, one with Tutela and one without.</p>
        <div className="tv-two">
          <SecondCase name="Without Tutela" outcome={view.secondRun.withoutGuard} blue={false} />
          <SecondCase name="With Tutela" outcome={view.secondRun.withGuard} blue />
        </div>
        <small className="tv-small">{`Recorded ${view.secondRun.date} at block ${view.secondRun.block} on a copy of Base. No real money.`}</small>
      </div>
      {view.mainnetReceipt ? (
        <p className="tv-small">
          Protect on Base (builder test): <a href={view.mainnetReceipt.href}>{view.mainnetReceipt.hash}</a>
        </p>
      ) : null}
    </section>
  );
}
