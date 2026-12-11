"use client";

import { ruleStatement } from "@/lib/ruleStatement";
import { estimateSentence, type EstimateState } from "@/lib/estimateText";
import { CONSENT_TEXT, REQUIRE_CONSENT } from "@/lib/consent";
import { SETUP_START_LABEL } from "@/lib/setupStart";
import type { Holding } from "@/lib/guardView";
import {
  checkRule,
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
const UPDATING_ESTIMATE = "Updating the estimate.";

export type SetupDraft = { reserveId: number; trigger: number; target: number; allowance: string; consent: boolean };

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
  const hold = {
    onPointerDown: () => onHold?.(true),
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
          <span className="big" data-testid="trigger-value">
            {formatHundredths(trigger)}
          </span>
        </div>
        <input
          id="trigger"
          type="range"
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
          <span>{formatHundredths(bounds.minTrigger)}</span>
          <span>{formatHundredths(bounds.maxTrigger)}</span>
        </div>
        <span className="help">
          {`Tutela can step in when your health factor falls below ${formatHundredths(trigger)}.${fall !== null ? ` That is about ${article(fall)} ${fall}% fall in ${fallStock} from now.` : ""}`}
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
          <span className="big" data-testid="target-value">
            {formatHundredths(target)}
          </span>
        </div>
        <input
          id="target"
          type="range"
          min={targetMin / 100}
          max={bounds.maxTarget / 100}
          step={0.01}
          value={target / 100}
          disabled={disabled}
          {...hold}
          onChange={(e) => onChange({ trigger, target: Math.max(targetMin, Math.round(Number(e.target.value) * 100)) })}
        />
        <div className="ends">
          <span>{formatHundredths(targetMin)}</span>
          <span>{formatHundredths(bounds.maxTarget)}</span>
        </div>
        <span className="help">
          {`Tutela repays enough to bring your health factor back to about ${formatHundredths(target)}.${repaysWholeLoan ? " This loan is small, so Tutela repays all of it." : ""}`}
        </span>
      </div>
    </>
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
  limitsText,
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
  limitsText: string;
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
  const ready = canStart && stock !== undefined && rule.ok && allowance !== null && consentOk;
  // The first thing that keeps the button off, shown beside it. The rule's own message is shown at the rule fields.
  const reason = ready
    ? null
    : (startReason ??
      (allowance === null ? "Enter a guard limit above 0." : !rule.ok ? "Change the rule above to continue." : !consentOk ? "Tick the box above to continue." : null));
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
        </div>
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
          <span className="t-tag">limit</span>
          <RuleStatement trigger={draft.trigger} target={draft.target} allowance={allowance === null ? "" : draft.allowance} symbol={stock?.symbol ?? "your stock"} />
        </div>
        <div>
          <span className="t-tag">estimate</span>
          <p className="statement" data-testid="setup-estimate">
            {estimate.kind === "reading" ? UPDATING_ESTIMATE : estimateSentence(estimate, draft.trigger)}
          </p>
        </div>
        <p className="costs" data-testid="limits-text">
          {limitsText}
        </p>
        <ol className="t-chips" aria-label="Steps">
          <li>Sign 1 of 2</li>
          <li>Sign 2 of 2</li>
          <li>Send</li>
        </ol>
        <p className="t-note">Two signatures and one transaction, from your own wallet.</p>
        {notice ? (
          <p className="t-note" role="status">
            {notice}
          </p>
        ) : null}
      </div>
    </section>
  );
}
