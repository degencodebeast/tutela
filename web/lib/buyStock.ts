import { shortAddress } from "./shortAddress";

/**
 * Where to buy a stock token on Aerodrome. The link is built from the stock's token address only, never from a display name.
 * The format is not set yet: it must be a browser-verified https address with `{token}` where the token address goes.
 * While it is null the page shows the short token address with a Copy button instead of a link. Do not guess a format: a test fails until it is set.
 */
export const AERODROME_BUY_URL: string | null = null;

/** The stocks with an Aerodrome pool: the pools named in contracts/script/DeployMainnet.s.sol (a test compares the two). Every stock the backend lists has one. */
export const AERODROME_POOL_SYMBOLS: readonly string[] = ["AAPLc", "AMZNc", "GOOGLc", "METAc", "MSFTc", "NVDAc", "TSLAc", "SPCXc"];

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export type BuyOption = { kind: "link"; href: string } | { kind: "address"; short: string; full: string };

/** What the page offers for one stock: a link, or the token address to copy while the link format is not set. Nothing when the stock has no pool or its address is bad. */
export function buyOnAerodrome(stock: { symbol: string; underlying: string } | undefined, template: string | null = AERODROME_BUY_URL): BuyOption | null {
  if (stock === undefined || !AERODROME_POOL_SYMBOLS.includes(stock.symbol) || !ADDRESS.test(stock.underlying)) return null;
  if (template !== null && /^https:\/\/\S+\{token\}\S*$/.test(template)) return { kind: "link", href: template.replace("{token}", stock.underlying) };
  return { kind: "address", short: shortAddress(stock.underlying), full: stock.underlying };
}
