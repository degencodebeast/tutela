import { apiRequest } from "@/lib/apiClient";
import { isSetupFault } from "@/lib/guardApi";
import { isAddress } from "@/lib/loanApi";

export const dynamic = "force-dynamic";

/** The setup estimate at the user's own trigger and target. The browser calls this route; only this server calls the Go server. */
export async function GET(request: Request, { params }: { params: Promise<{ address: string }> }): Promise<Response> {
  const { address } = await params;
  if (!isAddress(address)) return Response.json({ error: "not an address" }, { status: 400 });
  const { searchParams } = new URL(request.url);
  const query = new URLSearchParams();
  for (const key of ["reserve", "trigger", "target"]) query.set(key, searchParams.get(key) ?? "");
  // The typed allowance in token units: passed only when the caller sent it, so "absent" stays different from "empty".
  const allowance = searchParams.get("allowance");
  if (allowance !== null) query.set("allowance", allowance);
  try {
    const res = await apiRequest("estimate", address, undefined, query);
    return Response.json(await res.json(), { status: res.status });
  } catch (err) {
    return isSetupFault(err)
      ? Response.json({ error: "setup fault" }, { status: 500 })
      : Response.json({ error: "server not reachable" }, { status: 502 });
  }
}
