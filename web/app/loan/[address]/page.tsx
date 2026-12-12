import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { KeepLast } from "../../KeepLast";
import { FollowWallet } from "../../FollowWallet";
import { ForkLabel } from "../../ForkLabel";
import { PageFrame } from "../../PageFrame";
import { ReadingChain } from "../../ReadingChain";
import { LimitsBlock } from "../../LimitsBlock";
import { NotDeployed } from "../NotDeployed";
import { GuardPanel } from "./GuardPanel";
import { GuardUnreadable } from "./GuardUnreadable";
import { LoanHeading } from "./LoanHeading";
import { LiquidatedPanel } from "./LiquidatedPanel";
import { ArrivalWait, LoanOpenedCard } from "./LoanOpened";
import { HistoryWait } from "./HistoryWait";
import { HistoryReading, Receipts } from "./Receipts";
import { builderCodeSuffix } from "@/lib/builderCode";
import { percent } from "@/lib/guardLimits";
import { payLines } from "@/lib/setupCopy";
import { guardLimits } from "@/lib/termsConfig";
import { fetchGuard } from "@/lib/guardApi";
import { fetchWeekendWarning } from "@/lib/weekendApi";
import { fetchLoan, isAddress, liquidatedPlacement } from "@/lib/loanApi";
import { ProtectLine } from "./ProtectLine";
import { readSharedConfig } from "@/lib/sharedConfig";

export const dynamic = "force-dynamic";

async function Body({ address }: { address: `0x${string}` & { readonly __brand: "Address" } }) {
  const readAt = Date.now();
  const [result, guard, config, warning] = await Promise.all([fetchLoan(address), fetchGuard(address), readSharedConfig(), fetchWeekendWarning(address)]);

  if (result.kind === "error") {
    return (
      <>
        <KeepLast
          key="guard"
          failure={result.message}
          empty={
            <section className="t-panel t-msg" role="alert">
              <p>{result.message}</p>
            </section>
          }
        >
          {null}
        </KeepLast>
      </>
    );
  }
  if (result.view.kind === "noLoan") {
    // Right after a borrow in this tab the read may be behind it: ArrivalWait says "Opening your loan" until the debt shows.
    return (
      <ArrivalWait address={address}>
        <ForkLabel />
        {result.view.liquidation !== null ? <LiquidatedPanel liquidation={result.view.liquidation} mode={result.view.mode} /> : null}
        <section className="t-panel t-msg" role="status">
          <p>This wallet has no stock loan on Aave yet.</p>
          <div className="t-actions">
            <Link className="t-link-btn" href="/borrow">
              Borrow against your stock
            </Link>
            <Link className="t-link-btn" href="/health">
              Check another address
            </Link>
          </div>
        </section>
        {result.view.history === "reading" && result.view.liquidation === null ? <HistoryReading what="We're loading this loan's history. If it was liquidated, you should see it here." address={address} /> : null}
      </ArrivalWait>
    );
  }
  const placement = liquidatedPlacement(result.view);
  const liquidatedPanel =
    result.view.liquidation !== null ? <LiquidatedPanel liquidation={result.view.liquidation} mode={result.view.mode} earlier={result.view.kind === "loan"} /> : null;
  const page = (
    <>
      {/* Its button leads to the setup form, which shows only while the guard is off. */}
      {result.view.kind === "loan" && guard.kind !== "error" && !guard.view.rule.active ? <LoanOpenedCard address={address} /> : null}
      {placement === "first" ? liquidatedPanel : null}
      <KeepLast
        key="guard"
        failure={guard.kind === "error" ? guard.message : null}
        empty={<GuardUnreadable message={guard.kind === "error" ? guard.message : null} liquidated={placement === "afterHealth" ? liquidatedPanel : null} line={<ProtectLine view={result.view} />} />}
      >
        {guard.kind === "error" ? null : (
          <GuardPanel
            view={guard.view}
            readAt={readAt}
            suffix={builderCodeSuffix(config.builderCode.value)}
            payLines={payLines(guardLimits())}
            feePercent={percent(guardLimits().feeBps)}
            warning={warning}
            liquidated={result.view.liquidation !== null && result.view.kind !== "loan"}
            afterHealth={placement === "afterHealth" ? liquidatedPanel : null}
            protect={{ line: <ProtectLine view={result.view} />, runs: result.view.kind === "loan" && result.view.protectCheck.kind === "wouldSucceed", refusal: result.view.protectCheck.kind === "wouldRevert" ? result.view.protectCheck.reason : null }}
          />
        )}
      </KeepLast>
      <Receipts receipts={result.view.receipts} history={result.view.history} mode={result.view.mode} address={address} />
      {/* No debt and a history still loading (a liquidation a moment ago): read again until it is complete, for 60 s at most. */}
      <HistoryWait reading={result.view.kind === "noDebt" && result.view.history === "reading"} />
    </>
  );
  // No debt right after a borrow in this tab: the read may be behind it (see ArrivalWait). The card shows only with debt. The wrapper is there
  // for every kind, so a refresh that turns a loan with debt into one without keeps the panels below mounted, with their messages.
  return (
    <ArrivalWait address={address} active={result.view.kind === "noDebt"}>
      {page}
    </ArrivalWait>
  );
}

export default async function LoanPage({ params }: { params: Promise<{ address: string }> }) {
  if (!(await readSharedConfig()).guardDeployed) return <NotDeployed />;
  const { address } = await params;
  if (!isAddress(address)) notFound();
  return (
    <PageFrame current="loan" loanAddress={address} className="t-loan">
      <main className="t-main">
        <FollowWallet address={address} page="loan" />
        <LoanHeading address={address} />
        <Suspense fallback={<ReadingChain />}>
          <Body address={address} />
        </Suspense>
        <LimitsBlock />
      </main>
    </PageFrame>
  );
}
