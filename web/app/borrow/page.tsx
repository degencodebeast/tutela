import { readSharedConfig } from "@/lib/sharedConfig";
import { ForkLabel } from "../ForkLabel";
import { PageFrame } from "../PageFrame";
import { NotDeployed } from "../loan/NotDeployed";
import { BorrowEntry } from "./BorrowEntry";

// TUTELA_CONFIG picks the config at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

export default async function BorrowEntryPage() {
  if (!(await readSharedConfig()).guardDeployed) return <NotDeployed current="borrow" />;
  return (
    <PageFrame current="borrow">
      <main className="t-main">
        <h1 style={{ fontSize: 20, margin: "0 0 4px" }}>Borrow</h1>
        <ForkLabel />
        <BorrowEntry />
      </main>
    </PageFrame>
  );
}
