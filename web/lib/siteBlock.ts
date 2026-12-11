import {
  decideGate,
  isKnownUaRegion,
  REGION_HEADER,
  resolveCountry,
  resolveRegion,
  UNKNOWN_COUNTRY,
  type GateEnv,
} from "./usGate";

/**
 * Paths a blocked visitor can still load: exact matches only, no prefix. Both are plain HTML with inline
 * CSS, so they need no build assets, no wallet code and no network calls.
 */
export const EXEMPT_PATHS: readonly string[] = ["/region", "/terms", "/og.png"];

/**
 * The pages a link-preview bot may ask for: the start page and the Check a loan page, the two addresses a post links to. A bot gets the same static region page
 * there (with the preview tags), never an app page. Exact matches only.
 */
export const PREVIEW_PAGES: readonly string[] = ["/", "/health"];

/** The preview bots of the networks a post goes to, by user agent. A person can send these words too: all they get is the static region page. */
const PREVIEW_BOT = /(Twitterbot|Discordbot|TelegramBot|Slackbot|facebookexternalhit|LinkedInBot)/i;

export function isPreviewBot(userAgent: string | null): boolean {
  return userAgent !== null && PREVIEW_BOT.test(userAgent);
}

/**
 * "unconfirmed": we could not read a country. "region-unconfirmed": the country is UA and we could not read the
 * region. "closed": a known closed country or region.
 */
export type BlockReason = "unconfirmed" | "region-unconfirmed" | "closed";

function reasonFor(country: string, region: string): BlockReason {
  if (country === UNKNOWN_COUNTRY) return "unconfirmed";
  if (country === "UA" && !isKnownUaRegion(region)) return "region-unconfirmed";
  return "closed";
}

export type SiteDecision = { kind: "allow" } | { kind: "page"; reason: BlockReason; log?: string }
  | { kind: "preview"; reason: BlockReason; log?: string }
  | { kind: "deny"; log?: string };

/** Routes that are not pages get a 403; pages get the region page. */
function isNonPage(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/") || pathname.startsWith("/_next/");
}

/** The log line for a blocked UA request: the raw region only, escaped so a header value cannot forge a line. */
function uaLog(headers: Headers, env: GateEnv): string {
  const raw = (env.VERCEL === "1" ? headers.get(REGION_HEADER) : env.TUTELA_DEV_REGION) ?? "";
  return `blocked UA region ${JSON.stringify(raw.slice(0, 32))}`;
}

/**
 * Whether one request may use the site. The country comes from the one shared check (resolveCountry and
 * decideGate). The host name is never an input, so preview deployments are covered like production.
 */
export function decideSite(input: {
  pathname: string;
  headers: Headers;
  env: GateEnv;
  headerName: string;
}): SiteDecision {
  const { pathname, headers, env, headerName } = input;
  if (EXEMPT_PATHS.includes(pathname)) return { kind: "allow" };
  const country = resolveCountry(headers, env, headerName);
  const region = resolveRegion(headers, env);
  if (decideGate("site", country, region).allowed) return { kind: "allow" };
  const log = country === "UA" ? uaLog(headers, env) : undefined;
  if (isNonPage(pathname)) return { kind: "deny", log };
  if (PREVIEW_PAGES.includes(pathname) && isPreviewBot(headers.get("user-agent"))) return { kind: "preview", reason: reasonFor(country, region) };
  return { kind: "page", reason: reasonFor(country, region), log };
}
