import { amountText } from "./receiptView";

// The figures the demo speaks, written the way the page writes them. One place for the spec that prints the voice lines and the
// narration test that checks them, so the spoken text and the page can never differ again.
//   hf     a health factor wad (18 decimals), cut to two decimals. Go twin: FormatHealthFactor in backend/internal/loan/loan.go.
//   usdc   USDC base units, the receipt's amount format (at most six decimals, cut, trailing zeros past two dropped).
//   nvdac  NVDAc base units (8 decimals), the receipt's amount format.
export type FigureKind = "hf" | "usdc" | "nvdac";

const FORMAT: Record<FigureKind, { decimals: number; maxFraction: number }> = {
  hf: { decimals: 18, maxFraction: 2 },
  usdc: { decimals: 6, maxFraction: 6 },
  nvdac: { decimals: 8, maxFraction: 6 },
};

export function figure(kind: FigureKind, raw: string): string {
  const f = FORMAT[kind];
  return amountText(BigInt(raw), f.decimals, f.maxFraction);
}
