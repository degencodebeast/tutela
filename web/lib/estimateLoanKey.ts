/**
 * The loan an estimate is for: the stock supplied, and the debt to 3 significant digits. Interest adds to the debt at every read, so the
 * exact debt would make each poll a new question; 3 digits change after a repay or a borrow, and from interest only after days.
 */
export function estimateLoanKey(debtUnits: bigint, holdings: readonly { reserveId: number; supplied: bigint }[]): string {
  const digits = debtUnits.toString();
  const debt = digits.length <= 3 ? digits : `${digits.slice(0, 3)}e${digits.length - 3}`;
  return `${debt}:${holdings.map((h) => `${h.reserveId}=${h.supplied}`).join(",")}`;
}
