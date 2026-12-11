/** 250 gives "2.5", 10 gives "0.1", 200 gives "2". */
export function percent(bps: number): string {
  return String(bps / 100);
}


/** The guard's wait after a rescue reaches its target (TutelaGuard FULL_COOLDOWN). */
export const FULL_COOLDOWN_MINUTES = 15;
/** The guard's repay budget window (TutelaGuard BUDGET_WINDOW). */
export const BUDGET_WINDOW_MINUTES = 2;
