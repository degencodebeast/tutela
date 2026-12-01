import { htmlResponse, termsPageHtml } from "@/lib/staticPages";

export const dynamic = "force-dynamic";

export function GET(): Response {
  return htmlResponse(termsPageHtml(), 200);
}
