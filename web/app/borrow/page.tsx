import { percent } from "@/lib/guardLimits";
import { readSharedConfig } from "@/lib/sharedConfig";
import { guardLimits } from "@/lib/termsConfig";
import { ForkLabel } from "../ForkLabel";
import { PageFrame } from "../PageFrame";
import { NotDeployed } from "../loan/NotDeployed";
import { BorrowEntry } from "./BorrowEntry";

// TUTELA_CONFIG picks the config at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

export default async function BorrowEntryPage() {
  if (!(await readSharedConfig()).guardDeployed) return <NotDeployed current="borrow" />;
  const limits = guardLimits();
  return (
    <PageFrame current="borrow">
      <main className="t-main">
        <ForkLabel />
        <BorrowEntry feePercent={percent(limits.feeBps)} tipPercent={percent(limits.tipMaxBps)} />
      </main>
    </PageFrame>
  );
}
