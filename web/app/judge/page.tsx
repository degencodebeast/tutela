import { ForkLabel } from "../ForkLabel";
import { SiteHeader } from "../SiteHeader";
import { DrillReplay } from "./DrillReplay";
import { JudgeContent } from "./JudgeContent";
import { drillView } from "@/lib/drillView";
import { judgeView } from "@/lib/judgeView";
import { readJudgeSources } from "@/lib/judgeSources";

// ForkLabel reads TUTELA_CONFIG at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

export const metadata = { title: "Tutela: verify it yourself" };

export default async function JudgePage() {
  const { repoUrl, ...values } = await readJudgeSources();
  return (
    <div className="tutela">
      <SiteHeader current="judge" />
      <main className="t-main t-judge">
        <ForkLabel />
        <JudgeContent view={judgeView(values)} repoUrl={repoUrl} />
        <DrillReplay view={drillView(values)} />
      </main>
    </div>
  );
}
