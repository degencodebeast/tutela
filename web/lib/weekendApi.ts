import { parseWeekendView, type WeekendView } from "./weekend";
import type { Address } from "./loanApi";
import { apiRequest } from "./apiClient";

export type WeekendResult = { kind: "ok"; view: WeekendView } | { kind: "error"; message: string };

/** Reads the weekend line through the Go server. Runs on the Next server only: the bearer token never reaches the browser. */
export async function fetchWeekend(address: Address): Promise<WeekendResult> {
  try {
    const res = await apiRequest("weekend", address);
    if (!res.ok) return { kind: "error", message: "The weekend line could not be read right now." };
    return { kind: "ok", view: parseWeekendView(await res.json()) };
  } catch {
    return { kind: "error", message: "The weekend line could not be read right now." };
  }
}
