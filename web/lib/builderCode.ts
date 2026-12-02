import type { Hex } from "viem";

/** The ERC-8021 marker that ends every attributed calldata (16 bytes). */
const MARKER = "80218021802180218021802180218021";

/**
 * The Builder Code calldata suffix, ERC-8021 schema 0: the code in ascii, one byte for its length, one byte
 * for the schema id (0), then the marker. The code comes from the shared config (config/tutela.json), never
 * from a constant in the page.
 */
export function builderCodeSuffix(code: string): Hex {
  if (code === "" || !/^[\x21-\x7e]+$/.test(code) || code.includes(",")) {
    throw new Error("the Builder Code must be plain ascii with no comma");
  }
  if (code.length > 255) throw new Error("the Builder Code is too long");
  const bytes = [...code].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  return `0x${bytes}${code.length.toString(16).padStart(2, "0")}00${MARKER}`;
}

/** True when calldata ends with the suffix. */
export function endsWithSuffix(data: Hex, suffix: Hex): boolean {
  return data.toLowerCase().endsWith(suffix.slice(2).toLowerCase());
}
