import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AERO_SWAP, AERODROME_POOL_SYMBOLS, buyOnAero } from "./buyStock";

const repo = path.join(import.meta.dirname, "..", "..");
const read = (...p: string[]) => readFileSync(path.join(repo, ...p), "utf8");

/** The eight stock tokens of the market list, as the repository's market fixture names them (contracts/test/pools/PoolFork.sol). */
const marketList = (): [string, string][] =>
  [...read("contracts", "test", "pools", "PoolFork.sol").matchAll(/return \("(\w+)", (0x[0-9a-fA-F]{40})\)/g)].map((m) => [m[1]!, m[2]!]);

describe("buy a stock on Aero", () => {
  it("holds the base address and the format in one constant, verified in a browser: app.aero.xyz/swap with chain-id-dash-token values", () => {
    expect(AERO_SWAP).toEqual({ base: "https://app.aero.xyz/swap", chainId: 8453, usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" });
  });
  it("takes the USDC address from the mainnet deploy script, not from a typed copy", () => {
    expect(read("contracts", "script", "DeployMainnet.s.sol")).toContain(`address constant USDC = ${AERO_SWAP.usdc};`);
  });
  it("gives the exact link of every stock, built from that stock's token address in the market list", () => {
    const list = marketList();
    expect(list).toHaveLength(8);
    for (const [symbol, token] of list) {
      const r = buyOnAero({ symbol, underlying: token });
      expect(r?.href, symbol).toBe(`https://app.aero.xyz/swap?from=8453-0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913&to=8453-${token}`);
      expect(r?.full, symbol).toBe(token);
    }
  });
  it("matches the NVDAc token the backend names and the one the controller checked in a browser", () => {
    expect(read("backend", "internal", "fork", "fork.go")).toContain('common.HexToAddress("0xb20000000000000000000078ee7ce2fE4908108C")');
    const r = buyOnAero({ symbol: "NVDAc", underlying: "0xb20000000000000000000078ee7ce2fE4908108C" });
    expect(r?.href).toBe("https://app.aero.xyz/swap?from=8453-0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913&to=8453-0xb20000000000000000000078ee7ce2fE4908108C");
    expect(r?.short).toBe("0xb200...108C");
  });
  it("lists the stocks that have an Aerodrome pool: the pools the mainnet deploy script names, and none lacks one", () => {
    const named = [...read("contracts", "script", "DeployMainnet.s.sol").matchAll(/p\[\d+\] = 0x[0-9a-fA-F]{40}; \/\/ (\w+)/g)].map((m) => m[1]);
    expect([...AERODROME_POOL_SYMBOLS].sort()).toEqual([...named].sort());
    const go = read("backend", "internal", "loan", "positions.go");
    const symbols = [...(/var reserveSymbols = map\[int\]string\{([^}]*)\}/.exec(go)?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]!).filter((s) => s !== "USDC");
    expect(symbols.filter((s) => !AERODROME_POOL_SYMBOLS.includes(s))).toEqual([]);
  });
  it("gives nothing for a stock with no pool, a bad address, or no stock", () => {
    const token = "0xb20000000000000000000078ee7ce2fE4908108C";
    expect(buyOnAero({ symbol: "XYZc", underlying: token })).toBeNull();
    expect(buyOnAero({ symbol: "NVDAc", underlying: "0x12" })).toBeNull();
    expect(buyOnAero(undefined)).toBeNull();
  });
});
