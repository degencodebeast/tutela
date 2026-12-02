import type { GuardView } from "@/lib/guardView";
import { raiseTriggerPrefill, warningText, type WeekendWarning } from "@/lib/weekendWarning";

/** The warning before a feed pause, with one button that raises the borrower's own trigger. Shown only for a live rule. */
export function FridayWarning(props: {
  warning: WeekendWarning;
  rule: GuardView["rule"];
  bounds: GuardView["bounds"];
  walletReady: boolean;
  formOpen: boolean;
  onRaise: (trigger: number, target: number) => void;
}) {
  const prefill = raiseTriggerPrefill(props.warning.healthFactorAtEstimate, props.rule, props.bounds);
  return (
    <div className="t-banner" role="status" data-testid="weekend-warning">
      <p>{warningText(props.warning, props.rule.trigger)}</p>
      {prefill.kind === "raise" ? (
        <button
          type="button"
          data-testid="raise-trigger"
          disabled={!props.walletReady || props.formOpen}
          onClick={() => props.onRaise(prefill.trigger, prefill.target)}
        >
          Raise my trigger
        </button>
      ) : (
        <p data-testid="raise-trigger-none">
          Your trigger is already at or above the level this button would set. Repaying or supplying more stock is the other way to raise your health factor.
        </p>
      )}
    </div>
  );
}
