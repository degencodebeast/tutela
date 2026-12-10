import { ForkLabel } from "../ForkLabel";
import { PageFrame } from "../PageFrame";
import { DrillReplay } from "./DrillReplay";
import { JudgeContent } from "./JudgeContent";
import { drillView } from "@/lib/drillView";
import { judgeView } from "@/lib/judgeView";
import { readJudgeSources } from "@/lib/judgeSources";

// ForkLabel reads TUTELA_CONFIG at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

export const metadata = { title: "Tutela: verify it yourself" };

export default async function JudgePage({ searchParams }: { searchParams: Promise<{ drill?: string }> }) {
  const { drill } = await searchParams;
  const { repoUrl, ...values } = await readJudgeSources();
  return (
    <PageFrame current="judge">
      <main className="t-main t-judge">
        <ForkLabel />
        <JudgeContent view={judgeView(values)} repoUrl={repoUrl} />
        <DrillReplay view={drillView(values)} startAtReceipt={drill === "receipt"} />
      </main>
    </PageFrame>
  );
}
