import { parseWeekendWarning, type WeekendWarning } from "./weekendWarning";
import { parseWeekendView, type WeekendView } from "./weekend";
import type { Address } from "./loanApi";
import { apiRequest } from "./apiClient";

/** Said when the weekend prices could not be loaded. */
export const WEEKEND_ERROR_TEXT = "We couldn't load weekend prices. Try again in a minute.";

export type WeekendResult = { kind: "ok"; view: WeekendView } | { kind: "error"; message: string };

/**
 * The limit of the health page's weekend read, in fork and mainnet mode alike: after it the panel shows the error line, never a
 * loading box that stays. It is the mainnet call limit (the Go server's own mainnet deadline, 8 s, ends first there) and under the
 * page tests' 15 s wait.
 */
export const WEEKEND_TIMEOUT_MS = 10_000;

/** Reads the weekend line through the Go server. Runs on the Next server only: the bearer token never reaches the browser. */
export async function fetchWeekend(address: Address): Promise<WeekendResult> {
  const failed: WeekendResult = { kind: "error", message: WEEKEND_ERROR_TEXT };
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The call's own abort ends the request; this timer also ends a read whose body never finishes.
  const limit = new Promise<WeekendResult>((resolve) => {
    timer = setTimeout(() => resolve(failed), WEEKEND_TIMEOUT_MS);
  });
  const read = (async (): Promise<WeekendResult> => {
    try {
      const res = await apiRequest("weekend", address, WEEKEND_TIMEOUT_MS);
      if (!res.ok) return failed;
      return { kind: "ok", view: parseWeekendView(await res.json()) };
    } catch {
      return failed;
    }
  })();
  try {
    return await Promise.race([read, limit]);
  } finally {
    clearTimeout(timer);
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
