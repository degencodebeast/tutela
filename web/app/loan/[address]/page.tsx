import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ForkLabel } from "../../ForkLabel";
import { SiteHeader } from "../../SiteHeader";
import { ReadingChain } from "../../ReadingChain";
import { NotDeployed } from "../NotDeployed";
import { GuardPanel } from "./GuardPanel";
import { Receipts } from "./Receipts";
import { builderCodeSuffix } from "@/lib/builderCode";
import { limitsSummary, percent } from "@/lib/guardLimits";
import { guardLimits } from "@/lib/termsConfig";
import { fetchGuard } from "@/lib/guardApi";
import { fetchWeekendWarning } from "@/lib/weekendApi";
import { fetchLoan, isAddress, isWaitRefusal, type ProtectCheck } from "@/lib/loanApi";
import { readSharedConfig } from "@/lib/sharedConfig";

export const dynamic = "force-dynamic";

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

async function Body({ address }: { address: `0x${string}` & { readonly __brand: "Address" } }) {
  const [result, guard, config, warning] = await Promise.all([fetchLoan(address), fetchGuard(address), readSharedConfig(), fetchWeekendWarning(address)]);

  if (result.kind === "error") {
    return (
      <section className="t-panel t-msg" role="alert">
        <p>{result.message}</p>
      </section>
    );
  }
  if (result.view.kind === "noLoan") {
    return (
      <>
        <ForkLabel />
        <section className="t-panel t-msg" role="status">
          <p>This address has no loan on the spoke.</p>
        </section>
        <ProtectCheckLine check={result.view.protectCheck} />
      </>
    );
  }
  return (
    <>
      {guard.kind === "error" ? (
        <>
          <ForkLabel />
          <section className="t-panel t-msg" role="alert">
            <p>{guard.message}</p>
          </section>
        </>
      ) : (
        <GuardPanel
          view={guard.view}
          suffix={builderCodeSuffix(config.builderCode.value)}
          limitsText={limitsSummary(guardLimits())}
          feePercent={percent(guardLimits().feeBps)}
          warning={warning}
        />
      )}
      {result.view.kind === "noDebt" ? (
        <p data-testid="no-debt" role="status">
          No debt. Your stock is still supplied: you can withdraw it below.
        </p>
      ) : null}
      <ProtectCheckLine check={result.view.protectCheck} />
      <Receipts receipts={result.view.receipts} mode={result.view.mode} />
    </>
  );
}

export default async function LoanPage({ params }: { params: Promise<{ address: string }> }) {
  if (!(await readSharedConfig()).guardDeployed) return <NotDeployed />;
  const { address } = await params;
  if (!isAddress(address)) notFound();
  return (
    <div className="tutela">
      <SiteHeader current={null} />
      <main className="t-main">
        <h1 style={{ overflowWrap: "anywhere", fontSize: 20, margin: "0 0 4px" }}>
          Loan <span className="mono">{address}</span>
        </h1>
        <Suspense fallback={<ReadingChain />}>
          <Body address={address} />
        </Suspense>
      </main>
    </div>
  );
}
