import { isWaitRefusal, type LoanView, type ProtectCheck } from "@/lib/loanApi";

function ProtectCheckLine({ check }: { check: ProtectCheck }) {
  switch (check.kind) {
    case "wouldSucceed":
      return <p>Protect would run now.</p>;
    case "wouldRevert":
      if (isWaitRefusal(check.reason)) return <p data-testid="protect-waits">Protect would wait: the guard is resting. Its status above says until when.</p>;
      return (
        <p>
          Protect would revert: <code data-testid="revert-reason">{check.reason}</code>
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
    return (
      <p data-testid="no-debt" role="status">
        {view.liquidation === null
          ? "No debt. Your stock is still supplied: you can withdraw it below."
          : "No debt. A liquidation took part of your stock (see Liquidated above). The stock that is left is still supplied: you can withdraw it below."}
      </p>
    );
  }
  return <ProtectCheckLine check={view.protectCheck} />;
}
