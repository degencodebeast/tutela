import { htmlResponse, regionPageHtml } from "@/lib/staticPages";

export const dynamic = "force-dynamic";

export function GET(): Response {
  return htmlResponse(regionPageHtml(), 200);
}
