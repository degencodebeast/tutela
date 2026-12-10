// Privy's card onramp screen imports Stripe. This site logs in with a wallet only and never opens that screen, so the package is not
// installed; this stand-in keeps the build whole and fails plainly if the screen were ever opened.
export async function loadStripe(): Promise<never> {
  throw new Error("Card payments are not part of this site.");
}
