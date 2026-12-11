import type { GuardView } from "@/lib/guardView";
import { NO_RAISE_TEXT, raiseTriggerPrefill, warningText, type WeekendWarning } from "@/lib/weekendWarning";

/** The warning inside the pause window, with one button that raises the borrower's own trigger. Shown only for a live rule. */
export function PauseWarning(props: {
  warning: WeekendWarning;
  rule: GuardView["rule"];
  bounds: GuardView["bounds"];
  walletReady: boolean;
  formOpen: boolean;
  onRaise: (trigger: number, target: number) => void;
}) {
  // The button exists only before the pause, while prices are live; during the pause the text stands alone.
  const prefill = props.warning.paused ? ({ kind: "none" } as const) : raiseTriggerPrefill(props.warning, props.rule, props.bounds);
  const paragraphs = warningText(props.warning, props.rule.trigger);
  if (paragraphs.length === 0) return null;
  return (
    <div className="t-banner" role="status" data-testid="weekend-warning">
      {paragraphs.map((p) => (
        <p key={p}>{p}</p>
      ))}
      {prefill.kind === "raise" ? (
        <button
          type="button"
          data-testid="raise-trigger"
          disabled={!props.walletReady || props.formOpen}
          onClick={() => props.onRaise(prefill.trigger, prefill.target)}
        >
          Raise my trigger
        </button>
      ) : props.warning.paused ? null : (
        <p data-testid="raise-trigger-none">
          {NO_RAISE_TEXT}
        </p>
      )}
    </div>
  );
}
