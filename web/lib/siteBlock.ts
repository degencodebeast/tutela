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
 * Paths a blocked visitor can still load (Q43): exact matches only, no prefix. Both are plain HTML with inline
 * CSS, so they need no build assets, no wallet code and no network calls.
 */
export const EXEMPT_PATHS: readonly string[] = ["/region", "/terms"];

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
  return { kind: "page", reason: reasonFor(country, region), log };
}
