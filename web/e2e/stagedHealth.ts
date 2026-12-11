import { expect, type Locator } from "@playwright/test";

// The staged loan is sized to a health factor of 1.105 (StagedHealthFactor in backend/internal/fork). Interest accrues
// with wall time, so the page shows 1.10 at staging and a lower value a few minutes later. Every page check on the
// staged loan accepts this one range instead of an exact text. The range is one percent either side of 1.10: a wrong
// collateral factor or price moves the value further than that and still fails.
export const STAGED_HF_MIN = 1.09;
export const STAGED_HF_MAX = 1.11;

// The page's margin (liquidation drop) is 1 - 1/HF, rounded down to one decimal. The same health factor range gives its range:
// 8.2 to 9.9 percent. A stock-only loan has the same percent in the liquidation price, "$149.92 (−9.5%)".
const floorTenth = (percent: number) => Math.floor(percent * 10 + 1e-9) / 10;
export const STAGED_MARGIN_MIN = floorTenth((1 - 1 / STAGED_HF_MIN) * 100);
export const STAGED_MARGIN_MAX = floorTenth((1 - 1 / STAGED_HF_MAX) * 100);

/** True when the shown text is a percent number from STAGED_MARGIN_MIN to STAGED_MARGIN_MAX. */
export function marginInStagedRange(shown: string | null): boolean {
  if (shown === null || !/^\d+\.\d$/.test(shown.trim())) return false;
  const value = Number(shown);
  return value >= STAGED_MARGIN_MIN && value <= STAGED_MARGIN_MAX;
}

/** True when the shown text is a number from is a number from STAGED_HF_MIN to STAGED_HF_MAX. */
export function healthFactorInStagedRange(shown: string | null): boolean {
  if (shown === null || !/^\d+\.\d+$/.test(shown.trim())) return false;
  const value = Number(shown);
  return value >= STAGED_HF_MIN && value <= STAGED_HF_MAX;
}

/** The default trigger of the page rule (1.15): a protect that worked leaves the loan above it. */
export const ARMED_TRIGGER = 1.15;

/** True when the shown text is a health factor above the armed loan's trigger. */
export function healthFactorAboveTrigger(shown: string | null): boolean {
  if (shown === null || !/^\d+\.\d+$/.test(shown.trim())) return false;
  return Number(shown) > ARMED_TRIGGER;
}

/** The health factor after in a receipt line such as "Rescue receipt, run by 0x..., health factor after 1.25, block ...", or null. */
export function parseReceiptHealthFactor(receiptText: string | null): string | null {
  return /health factor after (\d+\.\d+)/.exec(receiptText ?? "")?.[1] ?? null;
}

/** Waits for the page's health factor to be in the staged range. */
export async function expectStagedHealthFactor(locator: Locator): Promise<void> {
  await expect
    .poll(async () => healthFactorInStagedRange(await locator.textContent()), { message: `health factor not in ${STAGED_HF_MIN} to ${STAGED_HF_MAX}` })
    .toBe(true);
}

/** Waits for the receipt's health factor after to be above the trigger of the armed loan. */
export async function expectReceiptHealthFactorAboveTrigger(receipt: Locator): Promise<void> {
  await expect
    .poll(async () => healthFactorAboveTrigger(parseReceiptHealthFactor(await receipt.textContent())), {
      message: `receipt health factor after not above ${ARMED_TRIGGER}`,
    })
    .toBe(true);
}

/** Waits for the margin line, and the drop in the liquidation price, to be in the staged range. The text around the numbers is checked exactly. */
export async function expectStagedMargin(liquidationPrice: Locator, marginLine: Locator): Promise<void> {
  const drop = async () => /^\$[\d,]+\.\d{2} \(−(\d+\.\d)%\)$/.exec((await liquidationPrice.textContent()) ?? "")?.[1] ?? null;
  const margin = async () => /^If all the stock in this loan falls (\d+\.\d)% together, it can be liquidated\.$/.exec((await marginLine.textContent()) ?? "")?.[1] ?? null;
  await expect.poll(async () => marginInStagedRange(await drop()), { message: `liquidation drop not in ${STAGED_MARGIN_MIN} to ${STAGED_MARGIN_MAX} percent` }).toBe(true);
  await expect.poll(async () => marginInStagedRange(await margin()), { message: `margin line not in ${STAGED_MARGIN_MIN} to ${STAGED_MARGIN_MAX} percent` }).toBe(true);
}
