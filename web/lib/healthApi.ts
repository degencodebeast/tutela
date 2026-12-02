import { parseHealthView, type HealthView } from "./health";
import type { Address } from "./loanApi";
import { secretHeaders } from "./serverSecret";

export type HealthResult = { kind: "ok"; view: HealthView } | { kind: "error"; message: string };

/** Reads one loan's health through the Go server. Runs on the Next server only: the secret header never reaches the browser. */
export async function fetchHealth(address: Address): Promise<HealthResult> {
  const base = process.env.TUTELA_API_URL ?? "http://127.0.0.1:8080";
  try {
    const res = await fetch(`${base}/api/health/${address}`, { cache: "no-store", headers: secretHeaders(process.env) });
    if (res.status === 503) return { kind: "error", message: "The chain data is not current right now. Try again in a minute." };
    if (!res.ok) return { kind: "error", message: "The loan could not be read. Check the address or try again." };
    return { kind: "ok", view: parseHealthView(await res.json()) };
  } catch {
    return { kind: "error", message: "The server is not reachable." };
  }
}
