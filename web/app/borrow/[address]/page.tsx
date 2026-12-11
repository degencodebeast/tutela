import { Suspense } from "react";
import { notFound } from "next/navigation";
import { CopyAddressButton } from "../../CopyAddressButton";
import { FollowWallet } from "../../FollowWallet";
import { KeepLast } from "../../KeepLast";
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
import { shortAddress } from "@/lib/shortAddress";
import { guardLimits } from "@/lib/termsConfig";

// TUTELA_CONFIG picks the config at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

async function Body({ address }: { address: `0x${string}` & { readonly __brand: "Address" } }) {
  const readAt = Date.now();
  const [guard, info, config] = await Promise.all([fetchGuard(address), fetchBorrowInfo(address), readSharedConfig()]);
  const failure = guard.kind === "error" ? guard.message : info.kind === "error" ? info.message : null;
  const limits = guardLimits();
  return (
    <>
      <ForkLabel />
      <KeepLast
        failure={failure}
        empty={
          <section className="t-panel t-msg" role="alert">
            <p>{failure}</p>
          </section>
        }
      >
        {guard.kind === "error" || info.kind === "error" ? null : (
          <BorrowPanel
            view={guard.view}
            readAt={readAt}
            suffix={builderCodeSuffix(config.builderCode.value)}
            stocks={info.info.stocks}
            costRows={costRows({ aprPercent: info.info.aprPercent, limits })}
            limitsText={limitsSummary(limits)}
            feePercent={percent(limits.feeBps)}
            mode={config.mode}
          />
        )}
      </KeepLast>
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
        <FollowWallet address={address} page="borrow" />
        <div className="t-addr-head">
          <h1 style={{ fontSize: 20, margin: 0 }}>
            Borrow{" "}
            <span className="mono" title={address}>
              {shortAddress(address)}
            </span>
          </h1>
          <CopyAddressButton address={address} />
        </div>
        <Suspense fallback={<ReadingChain />}>
          <Body address={address} />
        </Suspense>
      </main>
    </PageFrame>
  );
}
