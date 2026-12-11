"use client";

import type { CSSProperties } from "react";
import { ruleStatement } from "@/lib/ruleStatement";
import type { EstimateState } from "@/lib/estimateText";
import { CAN_DO_HEADING, guardAims, guardCanDo, MAY_SELL_HEADING, mayTakeSentence, PAY_HEADING, signSteps, signStepsHeading } from "@/lib/setupCopy";
import { CONSENT_TEXT, REQUIRE_CONSENT } from "@/lib/consent";
import { SETUP_START_LABEL } from "@/lib/setupStart";
import {
  AFTER_TARGET_WAIT,
  GUARD_LIMIT_HIGHER,
  GUARD_LIMIT_LOW,
  LARGE_LOAN_STEPS,
  NO_SETTING_REMOVES_RISK,
  RISK_TERMS_SUMMARY,
  TARGET_BLACK_AT,
  TARGET_HIGHER,
  TARGET_LOWER,
  TRIGGER_BLACK_AT,
  TRIGGER_HIGHER,
  TRIGGER_LOWER,
  TRIGGER_RED_AT,
  inkShare,
  riskFill,
  riskValueText,
  triggerNote,
} from "@/lib/riskNotes";
import type { Holding } from "@/lib/guardView";
import {
  checkRule,
  DEFAULT_TARGET,
  DEFAULT_TRIGGER,
  fallToTrigger,
  formatHundredths,
  parseAllowance,
  triggerAboveHealth,
  type RuleBounds,
} from "@/lib/ruleInput";

/** "an" before a number said with a vowel sound (8, 11, 18, 80 to 89), "a" before the rest. */
function article(n: number): string {
  return n === 8 || n === 11 || n === 18 || (n >= 80 && n <= 89) ? "an" : "a";
}

/** While the estimate for the values on screen is on its way: never an old figure. */

export type SetupDraft = { reserveId: number; trigger: number; target: number; allowance: string; consent: boolean };

/** The slider's own colour and filled part: red where liquidation risk is highest, black at `blackAt`, a smooth mix between. */
function riskStyle(value: number, min: number, max: number, redAt: number, blackAt: number): CSSProperties {
  const pct = max > min ? Math.round(((value - min) / (max - min)) * 10000) / 100 : 0;
  return { "--fill": riskFill(inkShare(value, redAt, blackAt)), "--pct": `${pct}%` } as CSSProperties;
}

/** The big value, with the tag "Default" when it is the default. Nothing more is said about the default. */
function Value({ testId, value, preset }: { testId: string; value: number; preset: number }) {
  return (
    <span className="t-valuebox">
      {value === preset ? <span className="t-tag">Default</span> : null}
      <span className="big" data-testid={testId}>
        {formatHundredths(value)}
      </span>
    </span>
  );
}

/** The rule fields: trigger, target and the R53 warning. Shared by setup and change rule. */
export function RuleFields({
  trigger,
  target,
  healthFactor,
  bounds,
  disabled,
  onChange,
  onHold,
  fallStock = null,
  repaysWholeLoan = false,
}: {
  bounds: RuleBounds;
  trigger: number;
  target: number;
  healthFactor: string | null;
  disabled: boolean;
  onChange: (next: { trigger: number; target: number }) => void;
  /** True while a slider is held with a pointer, false when it is let go: the estimate waits for the end of a drag. */
  onHold?: (holding: boolean) => void;
  /** The guarded stock's symbol when it is the only collateral, so the trigger can be told as a fall in that stock; null otherwise. */
  fallStock?: string | null;
  /** The loan is small enough that one step-in repays all of it. */
  repaysWholeLoan?: boolean;
}) {
  const fall = fallStock === null ? null : fallToTrigger(trigger, healthFactor);
  const targetMin = trigger + bounds.minTargetGap;
  // A pointer let go outside the slider never reaches it: the window hears the end of the hold, once.
  const holdStart = () => {
    onHold?.(true);
    if (typeof window === "undefined") return;
    const end = () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      onHold?.(false);
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  const hold = {
    onPointerDown: holdStart,
    onPointerUp: () => onHold?.(false),
    onPointerCancel: () => onHold?.(false),
    onBlur: () => onHold?.(false),
  };
  return (
    <>
      <div className="t-field">
        <div className="line">
          <label htmlFor="trigger" className="t-qlabel">
            <span className="t-kicker">Trigger</span>
            <span className="t-q">When should Tutela step in?</span>
          </label>
          <Value testId="trigger-value" value={trigger} preset={DEFAULT_TRIGGER} />
        </div>
        <input
          id="trigger"
          type="range"
          className="t-risk"
          style={riskStyle(trigger, bounds.minTrigger, bounds.maxTrigger, TRIGGER_RED_AT, TRIGGER_BLACK_AT)}
          aria-valuetext={riskValueText(trigger, TRIGGER_RED_AT, TRIGGER_BLACK_AT)}
          min={bounds.minTrigger / 100}
          max={bounds.maxTrigger / 100}
          step={0.01}
          value={trigger / 100}
          disabled={disabled}
          {...hold}
          onChange={(e) => {
            const t = Math.round(Number(e.target.value) * 100);
            onChange({ trigger: t, target: Math.max(target, t + bounds.minTargetGap) });
          }}
        />
        <div className="ends">
          <span>
            <b>{formatHundredths(bounds.minTrigger)}</b>
            {` ${TRIGGER_LOWER}`}
          </span>
          <span>
            <b>{formatHundredths(bounds.maxTrigger)}</b>
            {` ${TRIGGER_HIGHER}`}
          </span>
        </div>
        <span className="help">
          {`Tutela can step in when your health factor falls below ${formatHundredths(trigger)}.${fall !== null ? ` That is about ${article(fall)} ${fall}% fall in ${fallStock} from now.` : ""}`}
        </span>
        <span className="help" data-testid="trigger-note">
          {triggerNote(trigger, healthFactor)}
        </span>
      </div>
      {triggerAboveHealth(trigger, healthFactor) ? (
        <p className="t-warn" role="status" data-testid="trigger-warning">
          <i aria-hidden="true" />
          Your loan is already below this, so Tutela can step in right away.
        </p>
      ) : null}
      <div className="t-field">
        <div className="line">
          <label htmlFor="target" className="t-qlabel">
            <span className="t-kicker">Target</span>
            <span className="t-q">How far should it bring your loan back?</span>
          </label>
          <Value testId="target-value" value={target} preset={DEFAULT_TARGET} />
        </div>
        <input
          id="target"
          type="range"
          className="t-risk"
          style={riskStyle(target, targetMin, bounds.maxTarget, targetMin, TARGET_BLACK_AT)}
          aria-valuetext={riskValueText(target, targetMin, TARGET_BLACK_AT)}
          min={targetMin / 100}
          max={bounds.maxTarget / 100}
          step={0.01}
          value={target / 100}
          disabled={disabled}
          {...hold}
          onChange={(e) => onChange({ trigger, target: Math.max(targetMin, Math.round(Number(e.target.value) * 100)) })}
        />
        <div className="ends">
          <span>
            <b>{formatHundredths(targetMin)}</b>
            {` ${TARGET_LOWER}`}
          </span>
          <span>
            <b>{formatHundredths(bounds.maxTarget)}</b>
            {` ${TARGET_HIGHER}`}
          </span>
        </div>
        <span className="help">
          {`Tutela repays enough to bring your health factor back to about ${formatHundredths(target)}.${repaysWholeLoan ? " This loan is small, so Tutela repays all of it." : ""}`}
        </span>
      </div>
    </>
  );
}

/** "What do these mean?": a closed box with what a lower and a higher value of each setting does, and what no setting changes. */
function RiskTerms() {
  const rows: [string, string, string][] = [
    ["Trigger", TRIGGER_LOWER, TRIGGER_HIGHER],
    ["Target", TARGET_LOWER, TARGET_HIGHER],
    ["Guard limit", GUARD_LIMIT_LOW, GUARD_LIMIT_HIGHER],
  ];
  return (
    <details className="t-riskterms">
      <summary>{RISK_TERMS_SUMMARY}</summary>
      <table>
        <thead>
          <tr>
            <td />
            <th scope="col">Lower</th>
            <th scope="col">Higher</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, lower, higher]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              <td>{lower}</td>
              <td>{higher}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>{AFTER_TARGET_WAIT}</p>
      <p>{LARGE_LOAN_STEPS}</p>
      <p>
        {NO_SETTING_REMOVES_RISK} <a href="#known-limits">Known limits</a>
      </p>
    </details>
  );
}

/** The bound the rule sets, as one sentence. A limit, not an estimate. */
export function RuleStatement({ trigger, target, allowance, symbol }: { trigger: number; target: number; allowance: string; symbol: string }) {
  return (
    <p className="statement" data-testid="rule-statement">
      {ruleStatement({ trigger, target, allowance, symbol })}
    </p>
  );
}

export function SetupForm({
  stocks,
  bounds,
  draft,
  healthFactor,
  canStart,
  startReason,
  notice,
  payLines,
  estimate,
  onDraft,
  onStart,
  onHold,
  stockIsOnlyCollateral = false,
  repaysWholeLoan = false,
}: {
  stocks: Holding[];
  bounds: RuleBounds;
  draft: SetupDraft;
  healthFactor: string | null;
  canStart: boolean;
  /** Why the page cannot start setup (no debt, no wallet, no stock); null when it can. */
  startReason: string | null;
  notice: string | null;
  /** What the borrower pays when the guard acts, one line per cap. */
  payLines: string[];
  /** The setup estimate at the draft's own trigger and target. */
  estimate: EstimateState;
  onDraft: (next: SetupDraft) => void;
  onStart: () => void;
  onHold?: (holding: boolean) => void;
  /** The chosen stock is the loan's only collateral: the trigger help then says how far that stock may fall from now. */
  stockIsOnlyCollateral?: boolean;
  /** One step-in repays the whole loan. */
  repaysWholeLoan?: boolean;
}) {
  const stock = stocks.find((s) => s.reserveId === draft.reserveId);
  const rule = checkRule(draft.trigger, draft.target, bounds);
  const allowance = stock ? parseAllowance(draft.allowance, stock.decimals) : null;
  const consentOk = !REQUIRE_CONSENT || draft.consent;
  const stockName = stock?.symbol ?? "your stock";
  const steps = signSteps({ limit: allowance === null ? "" : draft.allowance, symbol: stockName });
  const ready = canStart && stock !== undefined && rule.ok && allowance !== null && consentOk;
  // The first thing that keeps the button off, shown beside it. The rule's own message is shown at the rule fields.
  const reason = ready
    ? null
    : (startReason ??
      (allowance === null ? "Enter a guard limit above 0." : !rule.ok ? "Change the settings above to continue." : !consentOk ? "Tick the box above to continue." : null));
  return (
    <section className="t-form" aria-label="Set up the guard">
      <div className="t-fields">
        {/* The loan-open card's "Turn on the guard" scrolls here and focuses it. */}
        <h2 id="guard-setup" tabIndex={-1}>
          Set up the guard
        </h2>
        <div className="t-field">
          <span className="lbl" id="stock-label">
            Guarded stock
          </span>
          <div className="t-radios" role="radiogroup" aria-labelledby="stock-label">
            {stocks.map((s) => (
              <button
                key={s.reserveId}
                type="button"
                role="radio"
                aria-checked={s.reserveId === draft.reserveId}
                onClick={() => onDraft({ ...draft, reserveId: s.reserveId })}
              >
                {s.symbol}
              </button>
            ))}
          </div>
          <span className="help">The one stock the guard may sell for this loan.</span>
        </div>
        <RuleFields
          trigger={draft.trigger}
          target={draft.target}
          healthFactor={healthFactor}
          bounds={bounds}
          disabled={false}
          onChange={(next) => onDraft({ ...draft, ...next })}
          onHold={onHold}
          fallStock={stockIsOnlyCollateral && stock ? stock.symbol : null}
          repaysWholeLoan={repaysWholeLoan}
        />
        <div className="t-field">
          <label htmlFor="allowance" className="t-qlabel">
            <span className="t-kicker">Guard limit</span>
            <span className="t-q">How much stock may it sell?</span>
          </label>
          <div className="t-input">
            <input
              id="allowance"
              inputMode="decimal"
              value={draft.allowance}
              onChange={(e) => onDraft({ ...draft, allowance: e.target.value })}
            />
            <span>{stock?.symbol ?? ""}</span>
          </div>
          {draft.allowance !== "" && allowance === null ? (
            <span className="help" role="alert">
              Enter an amount above 0 with at most {stock?.decimals ?? 8} decimals.
            </span>
          ) : null}
          <span className="help">Tutela can never take more than this. You can raise it later.</span>
          {stock && allowance !== null && allowance < stock.supplied ? (
            <span className="help" data-testid="limit-low">
              {GUARD_LIMIT_LOW}
            </span>
          ) : null}
        </div>
        <RiskTerms />
        {!rule.ok ? (
          <p className="t-warn" role="alert">
            <i aria-hidden="true" />
            {rule.message}
          </p>
        ) : null}
        {REQUIRE_CONSENT ? (
          <label className="consent">
            <input type="checkbox" checked={draft.consent} onChange={(e) => onDraft({ ...draft, consent: e.target.checked })} />
            <span>
              {CONSENT_TEXT}{" "}
              <a href="/terms" target="_blank" rel="noreferrer">
                Terms
              </a>
            </span>
          </label>
        ) : null}
        {/* Directly after the fields and the consent box; pinned to the bottom of a narrow screen. */}
        <div className="t-pin">
          <button type="button" className="t-cta-btn" disabled={!ready} aria-describedby={reason ? "setup-start-reason" : undefined} onClick={onStart}>
            {SETUP_START_LABEL}
          </button>
          {reason ? (
            <p className="t-note" id="setup-start-reason">
              {reason}
            </p>
          ) : null}
        </div>
      </div>
      <div className="t-card t-setupcard">
        <div>
          <h3>{CAN_DO_HEADING}</h3>
          <p data-testid="rule-statement">{guardCanDo({ trigger: draft.trigger, symbol: stockName, limit: allowance === null ? "" : draft.allowance })}</p>
          <p data-testid="setup-aim">{guardAims({ target: draft.target, repaysWholeLoan })}</p>
        </div>
        <div>
          <h3>{MAY_SELL_HEADING}</h3>
          <p data-testid="setup-estimate">{mayTakeSentence(estimate)}</p>
        </div>
        <div>
          <h3>{PAY_HEADING}</h3>
          <ul data-testid="limits-text">
            {payLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
        <div>
          <h3>{signStepsHeading(steps.length)}</h3>
          <ol className="t-steplist" data-testid="setup-steps">
            {steps.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        </div>
        {notice ? (
          <p className="t-note" role="status">
            {notice}
          </p>
        ) : null}
      </div>
    </section>
  );
}
