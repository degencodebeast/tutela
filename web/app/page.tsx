import { ForkLabel } from "./ForkLabel";
import { Landing } from "./Landing";
import { LandingFooter, LandingHeader } from "./LandingChrome";
import { PageFrame } from "./PageFrame";
import { drillView } from "@/lib/drillView";
import { GITHUB_URL } from "@/lib/landing";
import { readJudgeSources } from "@/lib/judgeSources";
import { readSharedConfig } from "@/lib/sharedConfig";

// TUTELA_CONFIG picks the config at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

export default async function StartPage() {
  // The address box always opens the health page: the address may be someone else's, and that page shows any wallet's loan.
  const { mode } = await readSharedConfig();
  const sources = await readJudgeSources();
  return (
    <PageFrame current={null} className="tl-root" header={<LandingHeader />} footer={<LandingFooter github={GITHUB_URL} />}>
      <Landing formAction="/health" mode={mode} sources={sources} forkLabel={<ForkLabel />} drill={drillView(sources)} />
    </PageFrame>
  );
}
