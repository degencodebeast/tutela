// Pure pieces of the health page: parsing the server's answer and the status words. No secrets, no fetch.

const WAD = 10n ** 18n;
/** Loan with no guard uses the default trigger and target (status words). */
const TRIGGER_WAD = (115n * WAD) / 100n;
const TARGET_WAD = (125n * WAD) / 100n;
const RAIL_MIN_WAD = WAD;
const RAIL_MAX_WAD = (160n * WAD) / 100n;

export type Status = "under" | "near" | "healthy";

/** Status from the unrounded health factor, so 1.2496 (shown as 1.25) is still near trigger. */
export function statusOf(healthFactorWad: bigint): Status {
  if (healthFactorWad < TRIGGER_WAD) return "under";
  if (healthFactorWad < TARGET_WAD) return "near";
  return "healthy";
}

/** Position on the rail from 1.00 to 1.60, in percent, clamped to 0..100. */
export function railPercent(wad: bigint): number {
  const clamped = wad < RAIL_MIN_WAD ? RAIL_MIN_WAD : wad > RAIL_MAX_WAD ? RAIL_MAX_WAD : wad;
  return (Number(clamped - RAIL_MIN_WAD) / Number(RAIL_MAX_WAD - RAIL_MIN_WAD)) * 100;
}

export const RAIL_TRIGGER_PERCENT = railPercent(TRIGGER_WAD);
export const RAIL_TARGET_PERCENT = railPercent(TARGET_WAD);

export function groupThousands(decimal: string): string {
  const [whole = "", frac] = decimal.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac === undefined ? grouped : `${grouped}.${frac}`;
}

export type Liquidation =
  | { kind: "price"; priceUsd: string; dropPercent: string }
  | { kind: "reached"; priceUsd: string }
  | { kind: "none" };

export type StockLine = { symbol: string; amount: string; priceUsd: string; valueUsd: string; liquidation: Liquidation };

export type HealthView =
  | { kind: "noLoan"; address: string }
  /** Stock on Aave and no debt (a loan repaid in full, or stock not borrowed against yet). */
  | { kind: "noDebt"; address: string }
  | {
      kind: "loan";
      address: string;
      healthFactor: string;
      healthFactorWad: bigint;
      collateralUsd: string;
      debtUsdc: string;
      marginPercent: string;
      stocks: StockLine[];
      /** The guard's own trigger and target (WAD) when its rule is on; null without one. */
      guard: { triggerWad: bigint; targetWad: bigint } | null;
    };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function str(v: Record<string, unknown>, key: string): string {
  const value = v[key];
  if (typeof value !== "string") throw new Error(`bad server response: ${key}`);
  return value;
}

function parseLiquidation(v: Record<string, unknown>): Liquidation {
  if (v.noSingleStockLiquidation === true) return { kind: "none" };
  const priceUsd = str(v, "liquidationPriceUsd");
  if (v.liquidationReached === true) return { kind: "reached", priceUsd };
  return { kind: "price", priceUsd, dropPercent: str(v, "dropPercent") };
}

function parseStock(v: unknown): StockLine {
  if (!isRecord(v)) throw new Error("bad server response: stock");
  return {
    symbol: str(v, "symbol"),
    amount: str(v, "amount"),
    priceUsd: str(v, "priceUsd"),
    valueUsd: str(v, "valueUsd"),
    liquidation: parseLiquidation(v),
  };
}

/** Parses the server's /api/health response at the boundary. */
/** Both values as whole WAD numbers, or no guard: absent, null or one of them alone is no guard. */
function parseGuardRule(trigger: unknown, target: unknown): { triggerWad: bigint; targetWad: bigint } | null {
  if (trigger === undefined || trigger === null || target === undefined || target === null) return null;
  if (typeof trigger !== "string" || typeof target !== "string" || !/^\d+$/.test(trigger) || !/^\d+$/.test(target)) throw new Error("bad server response");
  return { triggerWad: BigInt(trigger), targetWad: BigInt(target) };
}

export function parseHealthView(raw: unknown): HealthView {
  if (!isRecord(raw) || typeof raw.hasLoan !== "boolean") throw new Error("bad server response");
  const address = str(raw, "address");
  if (!raw.hasLoan) return { kind: raw.hasCollateral === true ? "noDebt" : "noLoan", address };
  const wad = str(raw, "healthFactorWad");
  if (!/^\d+$/.test(wad) || !Array.isArray(raw.stocks)) throw new Error("bad server response");
  return {
    kind: "loan",
    address,
    healthFactor: str(raw, "healthFactor"),
    healthFactorWad: BigInt(wad),
    collateralUsd: str(raw, "collateralUsd"),
    debtUsdc: str(raw, "debtUsdc"),
    marginPercent: str(raw, "marginPercent"),
    stocks: raw.stocks.map(parseStock),
    guard: parseGuardRule(raw.guardTriggerWad, raw.guardTargetWad),
  };
}

/** Said when the typed value is not an address. */
export const NOT_AN_ADDRESS_TEXT = "That isn't a Base wallet address. It should start with 0x, followed by 40 characters.";
