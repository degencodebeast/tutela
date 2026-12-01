export type GateAction = "site" | "borrow" | "setup" | "topUp" | "changeRule" | "health" | "repay" | "withdraw" | "guardOff";

/** Actions that add risk, and "site" (any use of the site). Blocked for visitors in a closed country. */
const BLOCKED_ACTIONS: ReadonlySet<GateAction> = new Set(["site", "borrow", "setup", "topUp", "changeRule"]);
const GATE_ACTIONS: ReadonlySet<string> = new Set([
  "site", "borrow", "setup", "topUp", "changeRule", "health", "repay", "withdraw", "guardOff",
]);

/** The US and its territories. Anything not a clear country code is "unknown" and also closed. */
const CLOSED_COUNTRIES: ReadonlySet<string> = new Set(["US", "PR", "GU", "VI", "AS", "MP", "UM"]);

export const UNKNOWN_COUNTRY = "unknown";

export type GateEnv = Readonly<Record<string, string | undefined>>;

export function isGateAction(v: string): v is GateAction {
  return GATE_ACTIONS.has(v);
}

function normalise(raw: string | null | undefined): string {
  const code = raw?.trim().toUpperCase() ?? "";
  return /^[A-Z]{2}$/.test(code) ? code : UNKNOWN_COUNTRY;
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

export function decideGate(action: GateAction, country: string): { allowed: boolean } {
  if (!BLOCKED_ACTIONS.has(action)) return { allowed: true };
  return { allowed: !CLOSED_COUNTRIES.has(country) && country !== UNKNOWN_COUNTRY };
}

/** The gate decision for one request: `?action=borrow` gives `{action, allowed}`. */
export function gateResponse(request: Request, env: GateEnv, headerName: string): Response {
  const action = new URL(request.url).searchParams.get("action") ?? "";
  if (!isGateAction(action)) return Response.json({ error: "unknown action" }, { status: 400 });
  const country = resolveCountry(request.headers, env, headerName);
  return Response.json({ action, allowed: decideGate(action, country).allowed });
}
