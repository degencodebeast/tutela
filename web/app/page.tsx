import { ForkLabel } from "./ForkLabel";
import { Waitlist } from "./Waitlist";
import { readSharedConfig } from "@/lib/sharedConfig";

// TUTELA_CONFIG picks the config at run time, so this page is rendered per request.
export const dynamic = "force-dynamic";

export default async function StartPage() {
  // While no guard is deployed, Check loan goes to the health page: there is no loan page to open.
  const { guardDeployed, waitlistUrl } = await readSharedConfig();
  return (
    <main>
      <h1>Tutela</h1>
      <ForkLabel />
      <form action={guardDeployed ? "/loan" : "/health"} method="get">
        <label htmlFor="address">Loan address</label>{" "}
        <input id="address" name="address" required pattern="0x[0-9a-fA-F]{40}" size={44} />{" "}
        <button type="submit">Check loan</button>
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
  );
}
