import { readSharedConfig } from "@/lib/sharedConfig";
import { ForkLabel } from "../ForkLabel";
import { SiteHeader } from "../SiteHeader";
import { NotDeployed } from "../loan/NotDeployed";
import { BorrowEntry } from "./BorrowEntry";

// TUTELA_CONFIG picks the config at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

export default async function BorrowEntryPage() {
  if (!(await readSharedConfig()).guardDeployed) return <NotDeployed />;
  return (
    <div className="tutela">
      <SiteHeader current={null} />
      <main className="t-main">
        <h1 style={{ fontSize: 20, margin: "0 0 4px" }}>Borrow</h1>
        <ForkLabel />
        <BorrowEntry />
      </main>
    </div>
  );
}
