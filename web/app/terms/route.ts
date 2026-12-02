import { htmlResponse, termsPageHtml } from "@/lib/staticPages";
import { readTermsInput } from "@/lib/termsConfig";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return htmlResponse(termsPageHtml(await readTermsInput()), 200);
}
