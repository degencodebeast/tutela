import type { Address } from "./loanApi";

export type ApiEnv = Readonly<Record<string, string | undefined>>;

/** The only routes the page server may call on the Go server. A caller picks a name, never a path. */
const ENDPOINTS = {
  health: (address: Address) => `/api/health/${address}`,
  loan: (address: Address) => `/api/loan/${address}`,
  guard: (address: Address) => `/api/guard/${address}`,
  guardCheck: (address: Address) => `/api/guard/${address}/check`,
  after: (address: Address) => `/api/after/${address}`,
  estimate: (address: Address) => `/api/estimate/${address}`,
  borrow: (address: Address) => `/api/borrow/${address}`,
  weekend: (address: Address) => `/api/weekend/${address}`,
} as const;

export type Endpoint = keyof typeof ENDPOINTS;

/** Routes with no address in them. Same rules: a caller picks a name, never a path. */
const PLAIN_ENDPOINTS = {
  gap: "/api/gap",
} as const;

export type PlainEndpoint = keyof typeof PLAIN_ENDPOINTS;

const CALL_TIMEOUT_MS = 10_000;
/** A fork answers a cold read from its upstream node: that took 7 s alone and passed 10 s with two forks. Fork mode only. */
const FORK_CALL_TIMEOUT_MS = 30_000;

let reportedMode: "fork" | "mainnet" | undefined;

/**
 * The limit of one call: 30 s when the Go server reports fork mode, 10 s otherwise. The server's own mode is the only truth:
 * it sends X-Tutela-Mode on every answer, and its start check refuses fork mode on a node that is not Anvil. The page asks the
 * embedded gap route once (no chain read), keeps the answer for the life of the process and, until it has one (an unreachable or
 * older server, a failed probe), uses 10 s.
 */
async function callTimeoutMs(env: ApiEnv): Promise<number> {
  if (reportedMode === undefined) {
    try {
      const res = await fetch(`${apiBase(env)}/api/gap`, {
        cache: "no-store",
        headers: bearerHeaders(env),
        redirect: "error",
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      const mode = res.headers.get("x-tutela-mode");
      await res.body?.cancel();
      if (mode === "fork" || mode === "mainnet") reportedMode = mode;
    } catch {
      // No answer yet: the call below fails or succeeds on its own, with the short limit.
    }
  }
  return reportedMode === "fork" ? FORK_CALL_TIMEOUT_MS : CALL_TIMEOUT_MS;
}

export function apiBase(env: ApiEnv): string {
  return env.TUTELA_API_URL || "http://127.0.0.1:8080";
}

/**
 * The bearer header for calls to the Go server. Server code only: the token comes from a server-only
 * environment value and never reaches the browser. Throws when it is missing, so a call never goes out without it.
 * The previous token (rotation) is only for the Go server to accept; it is never sent.
 */
export function bearerHeaders(env: ApiEnv): Record<string, string> {
  const token = env.TUTELA_API_TOKEN;
  if (!token) throw new Error("TUTELA_API_TOKEN must be set");
  return { Authorization: `Bearer ${token}` };
}

/**
 * One call to the Go server. The path comes from the fixed map, the address must be well formed, a redirect is an
 * error (the token never follows one) and a silent server ends the call after the timeout.
 */
export async function apiRequest(
  endpoint: Endpoint,
  address: Address,
  timeoutMs?: number,
  query?: URLSearchParams,
): Promise<Response> {
  const route = Object.hasOwn(ENDPOINTS, endpoint) ? ENDPOINTS[endpoint] : undefined;
  if (!route) throw new Error("unknown endpoint");
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error("bad address");
  const suffix = query && query.size > 0 ? `?${query}` : "";
  return fetch(`${apiBase(process.env)}${route(address)}${suffix}`, {
    cache: "no-store",
    headers: bearerHeaders(process.env),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs ?? (await callTimeoutMs(process.env))),
  });
}

/** One call to a Go server route that takes no address. Same bearer, redirect and timeout rules as apiRequest. */
export async function apiRequestPlain(endpoint: PlainEndpoint, timeoutMs?: number): Promise<Response> {
  const path = Object.hasOwn(PLAIN_ENDPOINTS, endpoint) ? PLAIN_ENDPOINTS[endpoint] : undefined;
  if (!path) throw new Error("unknown endpoint");
  return fetch(`${apiBase(process.env)}${path}`, {
    cache: "no-store",
    headers: bearerHeaders(process.env),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs ?? (await callTimeoutMs(process.env))),
  });
}
