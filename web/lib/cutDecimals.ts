import { formatUnits } from "viem";

/** An amount shortened to at most `places` decimals, always cut down, never rounded up; trailing zeros dropped. A balance that is not zero but cuts to zero says so. */
export function cutDecimals(units: bigint, decimals: number, places: number): string {
  const [whole = "0", frac = ""] = formatUnits(units, decimals).split(".");
  const cut = frac.slice(0, places).replace(/0+$/, "");
  if (units > 0n && whole === "0" && cut === "") return `less than 0.${"0".repeat(Math.max(places - 1, 0))}1`;
  return cut === "" ? whole : `${whole}.${cut}`;
}
