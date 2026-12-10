import { SiteHeader } from "../../SiteHeader";
import { Waitlist } from "../../Waitlist";
import { AddressForm } from "../AddressForm";
import { HealthResult } from "../HealthResult";
import { WeekendPanel } from "../WeekendPanel";
import { LimitsBlock } from "../../LimitsBlock";
import { GapPanel } from "../GapPanel";
import { fetchGaps } from "@/lib/gapApi";
import { fetchHealth } from "@/lib/healthApi";
import { isAddress } from "@/lib/loanApi";
import { fetchWeekend } from "@/lib/weekendApi";
import { readSharedConfig } from "@/lib/sharedConfig";

export const dynamic = "force-dynamic";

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

async function Gaps({ held }: { held: string[] }) {
  const result = await fetchGaps();
  return <GapPanel data={result.kind === "ok" ? result.data : null} held={held} />;
}

async function Body({ address }: { address: string }) {
  if (!isAddress(address)) return <Message text="That is not a Base address. It starts with 0x and has 40 more characters." />;
  const result = await fetchHealth(address);
  if (result.kind === "error") return <Message text={result.message} retryHref={`/health/${address}`} />;
  if (result.view.kind === "noLoan") {
    return (
      <>
        <Message text="This address has no loan on the Aave V4 stock market on Base." />
        <Gaps held={[]} />
      </>
    );
  }
  const config = await readSharedConfig();
  const weekend = await fetchWeekend(address);
  return (
    <>
      <HealthResult
        loan={result.view}
        dataLabel={config.mode === "fork" ? config.forkLabel : null}
        guardDeployed={config.guardDeployed}
        weekend={<WeekendPanel result={weekend} />}
      />
      <Gaps held={result.view.stocks.map((s) => s.symbol)} />
    </>
  );
}

export default async function HealthPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  const decoded = decodeURIComponent(address);
  const { waitlistUrl } = await readSharedConfig();
  return (
    <div className="tutela">
      <SiteHeader />
      <main className="t-main">
        <AddressForm defaultValue={decoded} />
        <Body address={decoded} />
        <LimitsBlock />
        <Waitlist url={waitlistUrl} />
      </main>
    </div>
  );
}
