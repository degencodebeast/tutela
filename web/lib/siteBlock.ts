import { decideGate, resolveCountry, resolveRegion, UNKNOWN_COUNTRY, UNKNOWN_REGION, type GateEnv } from "./usGate";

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
  if (country === "UA" && region === UNKNOWN_REGION) return "region-unconfirmed";
  return "closed";
}

export type SiteDecision = { kind: "allow" } | { kind: "page"; reason: BlockReason } | { kind: "deny" };

/** Routes that are not pages get a 403; pages get the region page. */
function isNonPage(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/") || pathname.startsWith("/_next/");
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
  if (isNonPage(pathname)) return { kind: "deny" };
  return { kind: "page", reason: reasonFor(country, region) };
}
