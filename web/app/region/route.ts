import { readGuardNote } from "@/lib/guardNote";
import { htmlResponse, regionPageHtml } from "@/lib/staticPages";

export const dynamic = "force-dynamic";

export function GET(): Response {
  return htmlResponse(regionPageHtml("closed", readGuardNote()), 200);
}
