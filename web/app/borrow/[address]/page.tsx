import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ForkLabel } from "../../ForkLabel";
import { PageFrame } from "../../PageFrame";
import { ReadingChain } from "../../ReadingChain";
import { NotDeployed } from "../../loan/NotDeployed";
import { BorrowPanel } from "./BorrowPanel";
import { builderCodeSuffix } from "@/lib/builderCode";
import { fetchBorrowInfo } from "@/lib/borrowApi";
import { costRows } from "@/lib/borrowCost";
import { fetchGuard } from "@/lib/guardApi";
import { limitsSummary, percent } from "@/lib/guardLimits";
import { isAddress } from "@/lib/loanApi";
import { readSharedConfig } from "@/lib/sharedConfig";
import { guardLimits } from "@/lib/termsConfig";

// TUTELA_CONFIG picks the config at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

async function Body({ address }: { address: `0x${string}` & { readonly __brand: "Address" } }) {
  const [guard, info, config] = await Promise.all([fetchGuard(address), fetchBorrowInfo(address), readSharedConfig()]);
  const failure = guard.kind === "error" ? guard.message : info.kind === "error" ? info.message : null;
  if (guard.kind === "error" || info.kind === "error") {
    return (
      <>
        <ForkLabel />
        <section className="t-panel t-msg" role="alert">
          <p>{failure}</p>
        </section>
      </>
    );
  }
  const limits = guardLimits();
  return (
    <>
      <ForkLabel />
      <BorrowPanel
        view={guard.view}
        suffix={builderCodeSuffix(config.builderCode.value)}
        stocks={info.info.stocks}
        costRows={costRows({ aprPercent: info.info.aprPercent, limits })}
        limitsText={limitsSummary(limits)}
        feePercent={percent(limits.feeBps)}
      />
    </>
  );
}

export default async function BorrowPage({ params }: { params: Promise<{ address: string }> }) {
  if (!(await readSharedConfig()).guardDeployed) return <NotDeployed current="borrow" />;
  const { address } = await params;
  if (!isAddress(address)) notFound();
  return (
    <PageFrame current="borrow" loanAddress={address}>
      <main className="t-main">
        <h1 style={{ overflowWrap: "anywhere", fontSize: 20, margin: "0 0 4px" }}>
          Borrow <span className="mono">{address}</span>
        </h1>
        <Suspense fallback={<ReadingChain />}>
          <Body address={address} />
        </Suspense>
      </main>
    </PageFrame>
  );
}
