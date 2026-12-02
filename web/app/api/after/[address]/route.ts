import { apiRequest } from "@/lib/apiClient";
import { isSetupFault } from "@/lib/guardApi";
import { isAddress } from "@/lib/loanApi";

export const dynamic = "force-dynamic";

/** The health factor after a withdraw, a repay or a borrow (with an optional deposit). The browser calls this route; only this server calls the Go server. */
export async function GET(request: Request, { params }: { params: Promise<{ address: string }> }): Promise<Response> {
  const { address } = await params;
  if (!isAddress(address)) return Response.json({ error: "not an address" }, { status: 400 });
  const { searchParams } = new URL(request.url);
  const query = new URLSearchParams();
  for (const key of ["action", "reserve", "amount"]) query.set(key, searchParams.get(key) ?? "");
  // The deposit leg of a borrow question: passed only when the caller sent it, so "absent" stays different from "empty".
  for (const key of ["depositReserve", "depositAmount"]) {
    const value = searchParams.get(key);
    if (value !== null) query.set(key, value);
  }
  try {
    const res = await apiRequest("after", address, undefined, query);
    return Response.json(await res.json(), { status: res.status });
  } catch (err) {
    return isSetupFault(err)
      ? Response.json({ error: "setup fault" }, { status: 500 })
      : Response.json({ error: "server not reachable" }, { status: 502 });
  }
}
