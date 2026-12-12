import { Suspense } from "react";
import { PageFrame } from "../../PageFrame";
import { AddressForm } from "../AddressForm";
import { HealthResult } from "../HealthResult";
import { WeekendLoading, WeekendPanel } from "../WeekendPanel";
import { LimitsBlock } from "../../LimitsBlock";
import { GapPanel } from "../GapPanel";
import { NoLoanCard } from "../NoLoanCard";
import { fetchGaps } from "@/lib/gapApi";
import { NOT_AN_ADDRESS_TEXT } from "@/lib/health";
import { fetchHealth } from "@/lib/healthApi";
import { isAddress, type Address } from "@/lib/loanApi";
import { fetchWeekend } from "@/lib/weekendApi";
import { readSharedConfig } from "@/lib/sharedConfig";

export const dynamic = "force-dynamic";

export const metadata = { title: "Check a loan" };

function Message({ text, retryHref }: { text: string; retryHref?: string }) {
  return (
    <section className="t-panel t-msg" role="status">
      <p>{text}</p>
      {retryHref ? (
        <a className="t-link-btn" href={retryHref}>
          Retry
        </a>
      ) : null}
    </section>
  );
}

/** The weekend panel, read on its own: the page sends the health result first and this panel when its read ends. */
async function Weekend({ address }: { address: Address }) {
  return <WeekendPanel result={await fetchWeekend(address)} />;
}

async function Gaps({ held }: { held: string[] }) {
  const result = await fetchGaps();
  return <GapPanel data={result.kind === "ok" ? result.data : null} held={held} />;
}

async function Body({ address }: { address: string }) {
  if (!isAddress(address)) return <Message text={NOT_AN_ADDRESS_TEXT} />;
  const result = await fetchHealth(address);
  if (result.kind === "error") return <Message text={result.message} retryHref={`/health/${address}`} />;
  const config = await readSharedConfig();
  if (result.view.kind === "noLoan" || result.view.kind === "noDebt") {
    return (
      <>
        <NoLoanCard guardDeployed={config.guardDeployed} noDebt={result.view.kind === "noDebt"} />
        <Gaps held={[]} />
      </>
    );
  }
  return (
    <>
      <HealthResult
        loan={result.view}
        dataLabel={config.mode === "fork" ? config.forkLabel : null}
        guardDeployed={config.guardDeployed}
        weekend={
          <Suspense fallback={<WeekendLoading />}>
            <Weekend address={address} />
          </Suspense>
        }
      />
      <Gaps held={result.view.stocks.map((s) => s.symbol)} />
    </>
  );
}

export default async function HealthPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  const decoded = decodeURIComponent(address);
  return (
    <PageFrame current="health">
      <main className="t-main">
        <AddressForm defaultValue={decoded} />
        <Body address={decoded} />
        <LimitsBlock />
      </main>
    </PageFrame>
  );
}
