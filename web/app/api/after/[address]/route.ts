import { apiBase, secretOrNull } from "@/lib/guardApi";
import { isAddress } from "@/lib/loanApi";

export const dynamic = "force-dynamic";

/** The health factor after a withdraw or repay. The browser calls this route; only this server calls the Go server. */
export async function GET(request: Request, { params }: { params: Promise<{ address: string }> }): Promise<Response> {
  const { address } = await params;
  if (!isAddress(address)) return Response.json({ error: "not an address" }, { status: 400 });
  const headers = secretOrNull();
  if (!headers) return Response.json({ error: "setup fault" }, { status: 500 });
  const { searchParams } = new URL(request.url);
  const query = new URLSearchParams();
  for (const key of ["action", "reserve", "amount"]) query.set(key, searchParams.get(key) ?? "");
  try {
    const res = await fetch(`${apiBase()}/api/after/${address}?${query}`, { cache: "no-store", headers });
    return Response.json(await res.json(), { status: res.status });
  } catch {
    return Response.json({ error: "server not reachable" }, { status: 502 });
  }
}
