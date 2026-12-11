import { parseWeekendWarning, type WeekendWarning } from "./weekendWarning";
import { parseWeekendView, type WeekendView } from "./weekend";
import type { Address } from "./loanApi";
import { apiRequest } from "./apiClient";

/** Said when the weekend prices could not be loaded. */
export const WEEKEND_ERROR_TEXT = "We couldn't load weekend prices. Try again in a minute.";

export type WeekendResult = { kind: "ok"; view: WeekendView } | { kind: "error"; message: string };

/** Reads the weekend line through the Go server. Runs on the Next server only: the bearer token never reaches the browser. */
export async function fetchWeekend(address: Address): Promise<WeekendResult> {
  try {
    const res = await apiRequest("weekend", address);
    if (!res.ok) return { kind: "error", message: WEEKEND_ERROR_TEXT };
    return { kind: "ok", view: parseWeekendView(await res.json()) };
  } catch {
    return { kind: "error", message: WEEKEND_ERROR_TEXT };
  }
}

/** Reads the pause warning data through the Go server. Null on any failure: the loan page works without the warning. */
export async function fetchWeekendWarning(address: Address): Promise<WeekendWarning | null> {
  try {
    const res = await apiRequest("weekend", address);
    if (!res.ok) return null;
    return parseWeekendWarning(await res.json());
  } catch {
    return null;
  }
}
