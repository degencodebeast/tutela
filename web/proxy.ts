import { NextResponse, type NextRequest } from "next/server";
import { readSharedConfig } from "@/lib/sharedConfig";
import { readGuardNote } from "@/lib/guardNote";
import { decideSite } from "@/lib/siteBlock";
import { htmlResponse, regionPageHtml } from "@/lib/staticPages";

// No matcher: this runs on every request (pages, /api, _next assets, data routes) on every deployment,
// preview hosts included. The decision never reads the host name.
export async function proxy(request: NextRequest): Promise<Response> {
  const { pathname } = request.nextUrl;
  let decision;
  try {
    const { countryHeader } = await readSharedConfig();
    decision = decideSite({ pathname, headers: request.headers, env: process.env, headerName: countryHeader });
  } catch {
    // Fail closed: if the config cannot be read, nobody gets in.
    decision = { kind: "deny" } as const;
  }
  if (decision.kind === "allow") return NextResponse.next();
  if (decision.log) console.warn(decision.log);
  // A link-preview bot on a shared link gets the same static region page with the preview tags, status 200. Nothing else changes for it.
  if (decision.kind === "preview") return htmlResponse(regionPageHtml(decision.reason, readGuardNote()), 200);
  if (decision.kind === "page") return htmlResponse(regionPageHtml(decision.reason, readGuardNote()), 451);
  return new Response("Tutela is not available in your region", { status: 403 });
}
