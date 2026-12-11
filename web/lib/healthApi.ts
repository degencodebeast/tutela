import { parseHealthView, type HealthView } from "./health";
import type { Address } from "./loanApi";
import { apiRequest } from "./apiClient";

export type HealthResult = { kind: "ok"; view: HealthView } | { kind: "error"; message: string };

/** Reads one loan's health through the Go server. Runs on the Next server only: the bearer token never reaches the browser. */
export async function fetchHealth(address: Address): Promise<HealthResult> {
  try {
    const res = await apiRequest("health", address);
    if (res.status === 503) return { kind: "error", message: "Could not load live loan data. Try again in a minute." };
    if (!res.ok) return { kind: "error", message: "We couldn't load this loan. Check the address and try again." };
    return { kind: "ok", view: parseHealthView(await res.json()) };
  } catch {
    return { kind: "error", message: "We can't reach our server. Try again in a minute." };
  }
}
