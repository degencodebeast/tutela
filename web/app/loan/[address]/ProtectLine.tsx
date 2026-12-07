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
    return (
      <p data-testid="no-debt" role="status">
        No debt. Your stock is still supplied: you can withdraw it below.
      </p>
    );
  }
  return <ProtectCheckLine check={view.protectCheck} />;
}
