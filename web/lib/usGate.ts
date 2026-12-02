export type GateAction = "site" | "borrow" | "setup" | "topUp" | "changeRule" | "health" | "repay" | "withdraw" | "guardOff";

/** Actions that add risk, and "site" (any use of the site). Blocked for visitors in a closed country. */
const BLOCKED_ACTIONS: ReadonlySet<GateAction> = new Set(["site", "borrow", "setup", "topUp", "changeRule"]);
const GATE_ACTIONS: ReadonlySet<string> = new Set([
  "site", "borrow", "setup", "topUp", "changeRule", "health", "repay", "withdraw", "guardOff",
]);

/**
 * Closed countries (Q43): the US and its territories, and the sanctioned countries CU, IR, KP and SY (Syria is
 * kept on purpose: sources disagree on whether its program ended in 2025, and blocking more is the safe side).
 * Anything not a clear country code is "unknown" and also closed. Recheck the list against OFAC before mainnet.
 */
const CLOSED_COUNTRIES: ReadonlySet<string> = new Set([
  "US", "PR", "GU", "VI", "AS", "MP", "UM", "CU", "IR", "KP", "SY",
]);

/**
 * Closed Ukrainian regions (Q43): Crimea 43, Sevastopol 40, Donetsk 14, Luhansk 09. They count only when the
 * country is UA. The rest of Ukraine stays open, but a UA visitor whose region is not a known code is closed too (Q43).
 */
const CLOSED_UA_REGIONS: ReadonlySet<string> = new Set(["43", "40", "14", "09"]);

/**
 * ISO 3166-2:UA, 27 codes, per en.wikipedia.org/wiki/ISO_3166-2:UA (revision 1385934436, 2026-11-16); recheck against ISO before mainnet.
 * For country UA only these are valid regions. Any other UA value is unconfirmed and closed (Q43).
 */
export const UA_REGIONS: readonly string[] = [
  "05", "07", "09", "12", "14", "18", "21", "23", "26", "30", "32", "35", "40", "43",
  "46", "48", "51", "53", "56", "59", "61", "63", "65", "68", "71", "74", "77",
];
const UA_REGION_SET: ReadonlySet<string> = new Set(UA_REGIONS);

export function isKnownUaRegion(region: string): boolean {
  return UA_REGION_SET.has(region);
}

/** The header the host sets for the visitor's region. Not in the shared config: it is used only here. */
export const REGION_HEADER = "x-vercel-ip-country-region";

export const UNKNOWN_COUNTRY = "unknown";
export const UNKNOWN_REGION = "unknown";

export type GateEnv = Readonly<Record<string, string | undefined>>;

export function isGateAction(v: string): v is GateAction {
  return GATE_ACTIONS.has(v);
}

function normalise(raw: string | null | undefined): string {
  const code = raw?.trim().toUpperCase() ?? "";
  return /^[A-Z]{2}$/.test(code) ? code : UNKNOWN_COUNTRY;
}

/**
 * A region code: 1 to 3 letters or digits after trim and upper-case (Q43). The host sets only the region part
 * of ISO 3166-2, with no country prefix (confirmed: country UA, region 43). A leading "UA-" is stripped, so
 * "UA-43" also reads as 43. Anything else is "unknown". For UA the code must also be on UA_REGIONS.
 */
export function normaliseRegion(raw: string | null | undefined): string {
  const code = (raw?.trim().toUpperCase() ?? "").replace(/^UA-/, "");
  return /^[A-Z0-9]{1,3}$/.test(code) ? code : UNKNOWN_REGION;
}

/** The visitor's region, with the same trust rule as the country: the host header on Vercel only. */
export function resolveRegion(headers: Headers, env: GateEnv): string {
  if (env.VERCEL === "1") return normaliseRegion(headers.get(REGION_HEADER));
  return normaliseRegion(env.TUTELA_DEV_REGION);
}

/**
 * The visitor's country. On Vercel the edge sets the header and replaces any client value, so it is read
 * there only. Anywhere else a client could send it, so the request header is never read: the country is
 * the server-only TUTELA_DEV_COUNTRY value, or unknown.
 */
export function resolveCountry(headers: Headers, env: GateEnv, headerName: string): string {
  if (env.VERCEL === "1") return normalise(headers.get(headerName));
  return normalise(env.TUTELA_DEV_COUNTRY);
}

export function decideGate(
  action: GateAction,
  country: string,
  region: string = UNKNOWN_REGION,
): { allowed: boolean } {
  if (!BLOCKED_ACTIONS.has(action)) return { allowed: true };
  if (country === UNKNOWN_COUNTRY || CLOSED_COUNTRIES.has(country)) return { allowed: false };
  if (country === "UA") return { allowed: isKnownUaRegion(region) && !CLOSED_UA_REGIONS.has(region) };
  return { allowed: true };
}

/** The gate decision for one request: `?action=borrow` gives `{action, allowed}`. */
export function gateResponse(request: Request, env: GateEnv, headerName: string): Response {
  const action = new URL(request.url).searchParams.get("action") ?? "";
  if (!isGateAction(action)) return Response.json({ error: "unknown action" }, { status: 400 });
  const country = resolveCountry(request.headers, env, headerName);
  const region = resolveRegion(request.headers, env);
  return Response.json({ action, allowed: decideGate(action, country, region).allowed });
}
