import type { RiskWarning } from "@/lib/riskWarning";

/**
 * The risk warning above the Borrow and Withdraw buttons: an icon, a bold title and its lines. The live region is always on the page,
 * so a screen reader hears the warning when it comes and goes.
 */
export function RiskCard({ warning, testIds }: { warning: RiskWarning | null; testIds: { blocked: string; room: string } }) {
  return (
    <div role="status" aria-live="polite">
      {warning ? (
        <div className="t-warn t-riskcard" data-testid={warning.blocked ? testIds.blocked : testIds.room}>
          <i aria-hidden="true" />
          <div>
            <strong>{warning.title}</strong>
            {warning.lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
