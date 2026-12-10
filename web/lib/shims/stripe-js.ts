// Stand-in for @stripe/stripe-js, set by the alias in next.config.ts. Privy's card purchase screen loads @stripe/crypto, which imports
// @stripe/stripe-js; the real package adds Stripe's script from js.stripe.com as soon as it is imported. This site logs in with a
// wallet only and never opens that screen, so nothing from Stripe is loaded. If anything ever calls this, it fails loudly.
export async function loadStripe(): Promise<never> {
  throw new Error("Card purchase is not part of this site.");
}
