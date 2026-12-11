import { plainRefusal, REFUSAL_FALLBACK, refusalName } from "@/lib/plainRefusal";

const CANNOT_NOW = "The guard can't step in right now.";
import { isWaitRefusal, type LoanView, type ProtectCheck } from "@/lib/loanApi";

function ProtectCheckLine({ check }: { check: ProtectCheck }) {
  switch (check.kind) {
    case "wouldSucceed":
      return <p className="t-nl ok">Your loan is below its trigger. The guard can step in now.</p>;
    case "wouldRevert":
      if (isWaitRefusal(check.reason)) return <p className="t-nl" data-testid="protect-waits">The guard is taking a short break after its last rescue. The status above says when it can step in again.</p>;
    {
      if (refusalName(check.reason) === "HealthAboveTrigger") return <p className="t-nl">Your loan is above its trigger, so the guard has nothing to do.</p>;
      // The reason follows the opening sentence, unless it is only the fallback, which says the same thing.
      const why = plainRefusal(check.reason);
      return why === REFUSAL_FALLBACK ? (
        <p className="t-nl">{CANNOT_NOW}</p>
      ) : (
        <p className="t-nl">
          {`${CANNOT_NOW} `}
          <span data-testid="revert-reason">{why}</span>
        </p>
      );
    }
    default: {
      const _exhaustive: never = check;
      return _exhaustive;
    }
  }
}

/** The line under the guard panel: what protect would do, or, with no debt, that there is nothing to protect (never the raw revert). */
export function ProtectLine({ view }: { view: LoanView }) {
  if (view.kind === "noDebt") {
    // After a liquidation part of the stock was taken: the line says what is left, never that all of it is still there.
    // While the history is still being read, "no liquidation found" does not mean there was none: the line says it cannot tell yet.
    const text =
      view.liquidation !== null
        ? "You have no debt. A liquidator took some of your stock, as shown under Liquidated. You can withdraw the rest any time."
        : view.history === "reading"
          ? "You have no debt. You can withdraw your stock any time. We're still checking if a liquidator took any of it."
          : "You have no debt. You can withdraw your stock any time.";
    return (
      <p className="t-nl" data-testid="no-debt" role="status">
        {text}
      </p>
    );
  }
  return <ProtectCheckLine check={view.protectCheck} />;
}
