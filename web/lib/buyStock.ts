import { shortAddress } from "./shortAddress";

/**
 * Where to buy a stock token on Aero (Aerodrome's app). Verified in a browser by the controller: the link is the base address with
 * `from` and `to` values, each the chain id, a dash, then the token address (the format without the chain id does NOT preselect).
 * The base, the chain and the format are kept here and nowhere else. USDC on Base: a test compares it with contracts/script/DeployMainnet.s.sol.
 */
export const AERO_SWAP = { base: "https://app.aero.xyz/swap", chainId: 8453, usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" } as const;

/** The stocks with an Aerodrome pool: the pools named in contracts/script/DeployMainnet.s.sol (a test compares the two). Every stock the backend lists has one. */
export const AERODROME_POOL_SYMBOLS: readonly string[] = ["AAPLc", "AMZNc", "GOOGLc", "METAc", "MSFTc", "NVDAc", "TSLAc", "SPCXc"];

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export type BuyOption = { href: string; short: string; full: string };

/**
 * The link and the short token address for one stock. The token address is the stock's `underlying` from the market list (the Aave
 * reserve list the server reads), never a typed copy and never a display name. Nothing when the stock has no pool or its address is bad.
 */
export function buyOnAero(stock: { symbol: string; underlying: string } | undefined): BuyOption | null {
  if (stock === undefined || !AERODROME_POOL_SYMBOLS.includes(stock.symbol) || !ADDRESS.test(stock.underlying)) return null;
  const { base, chainId, usdc } = AERO_SWAP;
  return { href: `${base}?from=${chainId}-${usdc}&to=${chainId}-${stock.underlying}`, short: shortAddress(stock.underlying), full: stock.underlying };
}
