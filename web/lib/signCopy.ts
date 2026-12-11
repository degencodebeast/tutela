import { TURN_ON_STEP } from "./setupCopy";

/** The wallet steps of setup, in order: Aave's position managers, the guard limit permit, the transaction that turns it on. */
export type SignStep = "managers" | "permit" | "send";
export const SETUP_SIGN_STEPS: readonly SignStep[] = ["managers", "permit", "send"];

export const SIGN_BUTTON = "Sign in your wallet";
const NO_FEE = "Nothing moves when you sign, and there is no network fee. Your wallet will show Aave's contract.";

export type SignScreen = { heading: string; lines: string[]; button: string };

/** One signing screen. The number comes from the steps this path really has, so a skipped step renumbers the rest. */
export function signScreen(step: SignStep, o: { steps: readonly SignStep[]; limit: string; symbol: string }): SignScreen {
  const at = `Step ${o.steps.indexOf(step) + 1} of ${o.steps.length}`;
  switch (step) {
    case "managers":
      return {
        heading: `${at}: Let Aave's helper contracts act on your loan`,
        lines: ["Two Aave contracts need your permission to repay your loan and withdraw your stock. They cannot borrow without a separate permission from you.", NO_FEE],
        button: SIGN_BUTTON,
      };
    case "permit":
      return { heading: `${at}: Set the guard limit`, lines: [`This lets the guard use up to ${o.limit} ${o.symbol} to protect your loan. ${NO_FEE}`], button: SIGN_BUTTON };
    case "send":
      return {
        heading: `${at}: ${TURN_ON_STEP}`,
        lines: ["This step turns the guard on. You pay a small network fee. Your wallet will show the Tutela guard contract."],
        button: TURN_ON_STEP,
      };
    default: {
      const _exhaustive: never = step;
      return _exhaustive;
    }
  }
}
