import { notFound } from "next/navigation";
import { ForkLabel } from "../../ForkLabel";
import { fetchLoan, isAddress, type ProtectCheck } from "@/lib/loanApi";
import { readSharedConfig } from "@/lib/sharedConfig";
import { NotDeployed } from "../NotDeployed";

export const dynamic = "force-dynamic";

function ProtectCheckLine({ check }: { check: ProtectCheck }) {
  switch (check.kind) {
    case "wouldSucceed":
      return <p>Protect would run now.</p>;
    case "wouldRevert":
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

export default async function LoanPage({ params }: { params: Promise<{ address: string }> }) {
  if (!(await readSharedConfig()).guardDeployed) return <NotDeployed />;
  const { address } = await params;
  if (!isAddress(address)) notFound();
  const result = await fetchLoan(address);

  return (
    <main>
      <h1 style={{ overflowWrap: "anywhere" }}>Loan {address}</h1>
      <ForkLabel />
      {result.kind === "error" ? (
        <p role="alert">{result.message}</p>
      ) : result.view.kind === "noLoan" ? (
        <>
          <p>This address has no loan on the spoke.</p>
          <ProtectCheckLine check={result.view.protectCheck} />
        </>
      ) : (
        <>
          <p>
            Health factor <strong data-testid="health-factor">{result.view.healthFactor}</strong>
          </p>
          <ProtectCheckLine check={result.view.protectCheck} />
          <h2>Receipts</h2>
          {result.view.receipts.length === 0 ? (
            <p>No receipts yet.</p>
          ) : (
            <ul>
              {result.view.receipts.map((r) => (
                <li key={r.txHash} data-testid="receipt">
                  Stub receipt: protect by {r.caller} at health factor {r.healthFactor}, block {r.blockNumber},
                  transaction <code>{r.txHash}</code>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </main>
  );
}
