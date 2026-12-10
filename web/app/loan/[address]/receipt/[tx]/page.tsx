import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ForkLabel } from "../../../../ForkLabel";
import { SiteHeader } from "../../../../SiteHeader";
import { ReadingChain } from "../../../../ReadingChain";
import { NotDeployed } from "../../../NotDeployed";
import { fetchLoan, isAddress } from "@/lib/loanApi";
import { readSharedConfig } from "@/lib/sharedConfig";
import { HistoryRefresh } from "../../HistoryRefresh";
import { BackLink, ReceiptNotFound, ReceiptView, findReceipt, isTxHash } from "./ReceiptView";

export const dynamic = "force-dynamic";

async function Body({ address, tx }: { address: `0x${string}` & { readonly __brand: "Address" }; tx: string }) {
  const result = await fetchLoan(address);
  if (result.kind === "error") {
    return (
      <>
        <BackLink address={address} />
        <section className="t-panel t-msg" role="alert">
          <p>{result.message}</p>
        </section>
      </>
    );
  }
  const receipt = result.view.kind === "noLoan" ? null : findReceipt(result.view.receipts, tx);
  return (
    <>
      <ForkLabel />
      <HistoryRefresh active={receipt === null && result.view.history === "reading"} />
      {receipt === null ? <ReceiptNotFound address={address} history={result.view.history} /> : <ReceiptView address={address} receipt={receipt} mode={result.view.mode} />}
    </>
  );
}

export default async function ReceiptPage({ params }: { params: Promise<{ address: string; tx: string }> }) {
  if (!(await readSharedConfig()).guardDeployed) return <NotDeployed />;
  const { address, tx } = await params;
  if (!isAddress(address) || !isTxHash(tx)) notFound();
  return (
    <div className="tutela">
      <SiteHeader current={null} />
      <main className="t-main">
        <Suspense fallback={<ReadingChain />}>
          <Body address={address} tx={tx} />
        </Suspense>
      </main>
    </div>
  );
}
