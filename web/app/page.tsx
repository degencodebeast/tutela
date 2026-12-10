import { ForkLabel } from "./ForkLabel";
import { PageFrame } from "./PageFrame";
import { Waitlist } from "./Waitlist";
import { readSharedConfig } from "@/lib/sharedConfig";

// TUTELA_CONFIG picks the config at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

export default async function StartPage() {
  // While no guard is deployed, Check loan goes to the health page: there is no loan page to open.
  const { guardDeployed, waitlistUrl } = await readSharedConfig();
  return (
    <PageFrame current={null}>
      <main className="t-main">
        <h1 style={{ fontSize: 20, margin: "0 0 4px" }}>Tutela</h1>
        <ForkLabel />
        <form className="t-find" action={guardDeployed ? "/loan" : "/health"} method="get" style={{ marginTop: 16 }}>
          <label htmlFor="address">Loan address</label>
          <div className="row">
            <input id="address" name="address" required pattern="0x[0-9a-fA-F]{40}" size={44} />
            <button className="t-btn" type="submit">
              Check loan
            </button>
          </div>
        </form>
        <p>
          <a href="/health">Check the health of any loan</a>
        </p>
        {guardDeployed ? (
          <p>
            <a href="/borrow">Borrow against your stock</a>
          </p>
        ) : null}
        {waitlistUrl === "" ? null : (
          <div className="tutela t-inline">
            <Waitlist url={waitlistUrl} />
          </div>
        )}
      </main>
    </PageFrame>
  );
}
