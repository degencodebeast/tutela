import { redirect } from "next/navigation";
import { readSharedConfig } from "@/lib/sharedConfig";
import { PageFrame } from "../PageFrame";
import { LoanEntry } from "./LoanEntry";
import { NotDeployed } from "./NotDeployed";

// TUTELA_CONFIG picks the config at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

/**
 * Your loan. The start page's form lands here with an address and goes to that loan. With no address the page asks
 * for a wallet: it never guesses an address and never sends the visitor back to the start page.
 */
export default async function LoanFormTarget({ searchParams }: { searchParams: Promise<{ address?: string }> }) {
  if (!(await readSharedConfig()).guardDeployed) return <NotDeployed />;
  const { address } = await searchParams;
  if (address) redirect(`/loan/${encodeURIComponent(address.trim())}`);
  return (
    <PageFrame current="loan">
      <main className="t-main">
        <LoanEntry />
      </main>
    </PageFrame>
  );
}
