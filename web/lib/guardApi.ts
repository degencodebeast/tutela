import { apiRequest } from "./apiClient";
import { parseGuardView, type GuardView } from "./guardView";
import type { Address } from "./loanApi";

export type GuardResult = { kind: "ok"; view: GuardView } | { kind: "error"; message: string };

const SETUP_ERROR = "The page could not call the server. This is a setup fault; the server log has the cause.";

/** A missing API token is a setup fault, not "server not reachable": log the cause and say so. */
export function isSetupFault(err: unknown): boolean {
  if (err instanceof Error && err.message.includes("TUTELA_API_TOKEN")) {
    console.error(`server token missing: ${err.message}`);
    return true;
  }
  return false;
}

/** Reads the guard's state for one loan through the Go server. Runs on the Next server only. */
export async function fetchGuard(address: Address): Promise<GuardResult> {
  try {
    const res = await apiRequest("guard", address);
    if (res.status === 503) return { kind: "error", message: "The chain data is not current right now. Try again in a minute." };
    if (!res.ok) return { kind: "error", message: `The server could not read the guard (status ${res.status}).` };
    return { kind: "ok", view: parseGuardView(await res.json()) };
  } catch (err) {
    return { kind: "error", message: isSetupFault(err) ? SETUP_ERROR : "The server is not reachable." };
  }
}
