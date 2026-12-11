import { apiRequest } from "@/lib/apiClient";
import { isSetupFault } from "@/lib/guardApi";
import { isAddress } from "@/lib/loanApi";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "cache-control": "no-store" } };

/** The loan's position at one block: the small read an open loan tab makes every 5 s between full guard reads. */
export async function GET(_request: Request, { params }: { params: Promise<{ address: string }> }): Promise<Response> {
  const { address } = await params;
  if (!isAddress(address)) return Response.json({ error: "not an address" }, { status: 400, ...NO_STORE });
  try {
    const res = await apiRequest("guardCheck", address);
    return Response.json(await res.json(), { status: res.status, ...NO_STORE });
  } catch (err) {
    return isSetupFault(err)
      ? Response.json({ error: "setup fault" }, { status: 500, ...NO_STORE })
      : Response.json({ error: "server not reachable" }, { status: 502, ...NO_STORE });
  }
}
