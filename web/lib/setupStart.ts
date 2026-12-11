/** The words on the button that starts guard setup, whatever its state. */
export const SETUP_START_LABEL = "Turn on the guard";

/**
 * The button that starts guard setup: on only for a loan that has debt and stock, with the wallet connected. With no debt the guard has
 * nothing to protect. When it is off, `reason` says why, shown beside the button.
 */
export function setupStart(input: { hasLoan: boolean; holdings: number; walletReady: boolean }): { canStart: boolean; reason: string | null } {
  if (!input.hasLoan) return { canStart: false, reason: "No debt: the guard has nothing to protect." };
  if (!input.walletReady) return { canStart: false, reason: "Connect wallet to start." };
  if (input.holdings === 0) return { canStart: false, reason: "This loan has no stock for the guard to sell." };
  return { canStart: true, reason: null };
}
