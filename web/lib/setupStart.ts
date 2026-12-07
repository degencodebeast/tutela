/** The button that starts guard setup: on only for a loan that has debt and stock, with the wallet connected. With no debt the guard has nothing to protect. */
export function setupStart(input: { hasLoan: boolean; holdings: number; walletReady: boolean }): { canStart: boolean; label: string } {
  if (!input.hasLoan) return { canStart: false, label: "No debt: the guard has nothing to protect" };
  if (!input.walletReady) return { canStart: false, label: "Connect your wallet to turn the guard on" };
  return { canStart: input.holdings > 0, label: "Turn guard on" };
}
