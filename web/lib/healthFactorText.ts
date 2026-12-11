import { amountText } from "./receiptView";

/**
 * One health factor text for the whole site. Aave reports a position with no debt as type(uint256).max: the page never prints that
 * number. The server keeps the raw value in its answers; the page turns it into words here.
 */
export const NO_DEBT = "No debt";

/** At and above this wad (2^255, half of type(uint256).max) a health factor means no debt: no real loan comes near it. */
export const NO_DEBT_WAD_FROM = 2n ** 255n;
const WAD = 10n ** 18n;

/** True for the server's health factor text (decimal, two places) of a position with no debt. */
export function isNoDebt(shown: string): boolean {
  const whole = shown.split(".")[0] ?? "";
  if (!/^\d+$/.test(whole)) return false;
  return BigInt(whole) * WAD >= NO_DEBT_WAD_FROM - WAD;
}

/** The server's health factor text as the page prints it: "No debt" for none or Aave's no-debt value, else as it is. */
export function healthFactorText(shown: string | null): string {
  return shown === null || isNoDebt(shown) ? NO_DEBT : shown;
}

/** A raw health factor (wad) as the page prints it, cut to `places` decimals, never rounded up: "No debt" at and above the ceiling. */
export function healthFactorFromWad(wad: bigint, places: number): string {
  return wad >= NO_DEBT_WAD_FROM ? NO_DEBT : amountText(wad, 18, places);
}
