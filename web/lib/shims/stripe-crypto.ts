// Stand-in for @stripe/crypto, set by the alias in next.config.ts. Privy's card purchase screen loads it; the real package adds
// Stripe's scripts (crypto-js.stripe.com, js.stripe.com) as soon as it is evaluated, and imports @stripe/stripe-js, which does the
// same. This site logs in with a wallet only and never opens that screen, so nothing from Stripe is built in. Any call fails loudly.
const NOT_HERE = "Card purchase is not part of this site.";

export async function loadCryptoOnrampAndInitialize(): Promise<never> {
  throw new Error(NOT_HERE);
}

export async function loadStripeOnramp(): Promise<never> {
  throw new Error(NOT_HERE);
}

export function getStandaloneOnrampUrl(): never {
  throw new Error(NOT_HERE);
}
