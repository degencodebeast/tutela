import { PageFrame } from "../PageFrame";
import { JudgeContent } from "./JudgeContent";
import { drillView } from "@/lib/drillView";
import { readJudgeSources } from "@/lib/judgeSources";
import { GITHUB_URL } from "@/lib/landing";
import { guardLimits } from "@/lib/termsConfig";
import { technicalChecksHref, verifyView } from "@/lib/verifyView";

// The mainnet receipt comes from the config chosen at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

export const metadata = { title: "Tutela: verify it yourself" };

export default async function JudgePage({ searchParams }: { searchParams: Promise<{ drill?: string }> }) {
  const { drill } = await searchParams;
  const sources = await readJudgeSources();
  return (
    <PageFrame current="judge">
      <main className="t-main t-judge">
        <JudgeContent
          view={verifyView(guardLimits())}
          drill={drillView(sources)}
          technicalHref={technicalChecksHref(GITHUB_URL)}
          startAtReceipt={drill === "receipt"}
        />
      </main>
    </PageFrame>
  );
}
