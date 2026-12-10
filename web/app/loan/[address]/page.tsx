import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ForkLabel } from "../../ForkLabel";
import { SiteHeader } from "../../SiteHeader";
import { ReadingChain } from "../../ReadingChain";
import { LimitsBlock } from "../../LimitsBlock";
import { NotDeployed } from "../NotDeployed";
import { GuardPanel } from "./GuardPanel";
import { LoanHeading } from "./LoanHeading";
import { LiquidatedPanel } from "./LiquidatedPanel";
import { HistoryReading, Receipts } from "./Receipts";
import { HistoryRefresh } from "./HistoryRefresh";
import { builderCodeSuffix } from "@/lib/builderCode";
import { limitsSummary, percent } from "@/lib/guardLimits";
import { guardLimits } from "@/lib/termsConfig";
import { fetchGuard } from "@/lib/guardApi";
import { fetchWeekendWarning } from "@/lib/weekendApi";
import { fetchLoan, isAddress, liquidatedPlacement } from "@/lib/loanApi";
import { ProtectLine } from "./ProtectLine";
import { readSharedConfig } from "@/lib/sharedConfig";

export const dynamic = "force-dynamic";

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
        {result.view.liquidation !== null ? <LiquidatedPanel liquidation={result.view.liquidation} mode={result.view.mode} /> : null}
        <section className="t-panel t-msg" role="status">
          <p>This address has no loan on the spoke.</p>
        </section>
        {result.view.history === "reading" && result.view.liquidation === null ? <HistoryReading what="A liquidation may show here when it is done." /> : null}
        <HistoryRefresh active={result.view.history === "reading"} />
        <ProtectLine view={result.view} />
      </>
    );
  }
  const placement = liquidatedPlacement(result.view);
  const liquidatedPanel =
    result.view.liquidation !== null ? <LiquidatedPanel liquidation={result.view.liquidation} mode={result.view.mode} earlier={result.view.kind === "loan"} /> : null;
  return (
    <>
      {placement === "first" ? liquidatedPanel : null}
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
          liquidated={result.view.liquidation !== null && result.view.kind !== "loan"}
          afterHealth={placement === "afterHealth" ? liquidatedPanel : null}
        />
      )}
      <ProtectLine view={result.view} />
      <Receipts receipts={result.view.receipts} history={result.view.history} mode={result.view.mode} address={address} />
      <HistoryRefresh active={result.view.history === "reading"} />
    </>
  );
}

export default async function LoanPage({ params }: { params: Promise<{ address: string }> }) {
  if (!(await readSharedConfig()).guardDeployed) return <NotDeployed />;
  const { address } = await params;
  if (!isAddress(address)) notFound();
  return (
    <div className="tutela t-loan">
      <SiteHeader current={null} />
      <main className="t-main">
        <LoanHeading address={address} />
        <Suspense fallback={<ReadingChain />}>
          <Body address={address} />
        </Suspense>
        <LimitsBlock />
      </main>
    </div>
  );
}
