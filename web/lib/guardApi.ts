import { parseGuardView, type GuardView } from "./guardView";
import type { Address } from "./loanApi";
import { secretHeaders } from "./serverSecret";

export type GuardResult = { kind: "ok"; view: GuardView } | { kind: "error"; message: string };

const SETUP_ERROR = "The page could not call the server. This is a setup fault; the server log has the cause.";

/** The shared secret header, or null after logging why it is missing. A setup fault must not read as "server not reachable". */
export function secretOrNull(): Record<string, string> | null {
  try {
    return secretHeaders(process.env);
  } catch (err) {
    console.error(`server secret missing: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

export function apiBase(): string {
  return process.env.TUTELA_API_URL ?? "http://127.0.0.1:8080";
}

/** Reads the guard's state for one loan through the Go server. Runs on the Next server only. */
export async function fetchGuard(address: Address): Promise<GuardResult> {
  const headers = secretOrNull();
  if (!headers) return { kind: "error", message: SETUP_ERROR };
  try {
    const res = await fetch(`${apiBase()}/api/guard/${address}`, { cache: "no-store", headers });
    if (!res.ok) return { kind: "error", message: `The server could not read the guard (status ${res.status}).` };
    return { kind: "ok", view: parseGuardView(await res.json()) };
  } catch {
    return { kind: "error", message: "The server is not reachable." };
  }
}
