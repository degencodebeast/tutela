import { readSharedConfig } from "@/lib/sharedConfig";
import { gateResponse } from "@/lib/usGate";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const { countryHeader } = await readSharedConfig();
  return gateResponse(request, process.env, countryHeader);
}
