/**
 * The consent checkbox before setup (spec 4.7). Kept in one place so it can be kept, reworded or removed by
 * one small change: set REQUIRE_CONSENT to false and the setup form shows no checkbox and asks for no tick.
 */
export const REQUIRE_CONSENT = true;
export const CONSENT_TEXT =
  "I confirm I am not a US person, am eligible under my local law, and understand the guard sells part of my stock to repay my loan.";
/** The consent checkbox on the borrow screen: the two eligibility statements only. The guard is not turned on by a borrow, so the guard clause is not here. */
export const BORROW_CONSENT_TEXT = "I confirm I am not a US person and am eligible under my local law.";
