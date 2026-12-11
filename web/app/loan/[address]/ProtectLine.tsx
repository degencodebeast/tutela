import { plainRefusal } from "@/lib/plainRefusal";
import { isWaitRefusal, type LoanView, type ProtectCheck } from "@/lib/loanApi";

function ProtectCheckLine({ check }: { check: ProtectCheck }) {
  switch (check.kind) {
    case "wouldSucceed":
      return <p className="t-nl ok">Protect can run now.</p>;
    case "wouldRevert":
      if (isWaitRefusal(check.reason)) return <p className="t-nl" data-testid="protect-waits">The guard is taking a short break after its last rescue. The status above says when it can step in again.</p>;
      return (
        <p className="t-nl">
          Protect would not run now. <span data-testid="revert-reason">{plainRefusal(check.reason)}</span>
        </p>
      );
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
        ? "You have no debt. A liquidator took some of your stock, as shown under Liquidated. You can withdraw the rest below."
        : view.history === "reading"
          ? "You have no debt. You can withdraw your stock below. We're still checking if a liquidator took any of it."
          : "You have no debt. You can withdraw your stock below.";
    return (
      <p className="t-nl" data-testid="no-debt" role="status">
        {text}
      </p>
    );
  }
  return <ProtectCheckLine check={view.protectCheck} />;
}
