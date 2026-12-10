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
  // While no guard is deployed, the form goes to the health page: there is no loan page to open.
  const { guardDeployed, mode } = await readSharedConfig();
  const sources = await readJudgeSources();
  return (
    <PageFrame current={null} className="tl-root" header={<LandingHeader />} footer={<LandingFooter github={GITHUB_URL} />}>
      <Landing formAction={guardDeployed ? "/loan" : "/health"} mode={mode} sources={sources} forkLabel={<ForkLabel />} drill={drillView(sources)} />
    </PageFrame>
  );
}
