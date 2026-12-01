import { decideGate, resolveCountry, type GateEnv } from "./usGate";

/**
 * Paths a blocked visitor can still load. The region page needs none of the build assets: it is plain HTML
 * with inline CSS. The Terms page is exempt because the region page links to it (builder may change this).
 */
export const EXEMPT_PATHS: readonly string[] = ["/region", "/terms"];

export type SiteDecision = { kind: "allow" } | { kind: "page" } | { kind: "deny" };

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
  if (decideGate("site", country).allowed) return { kind: "allow" };
  return isNonPage(pathname) ? { kind: "deny" } : { kind: "page" };
}
