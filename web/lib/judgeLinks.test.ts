import { describe, expect, it } from "vitest";
import { mainnetLinks } from "./judgeLinks";

const guard = "0x1111111111111111111111111111111111111111";
const tx = "0x" + "ab".repeat(32);

describe("mainnet links on the judge page", () => {
  it("hides every link while no value exists", () => {
    expect(mainnetLinks({})).toEqual({ guard: null, source: null, receipt: null });
    expect(mainnetLinks({ guard: "", protectTx: "" })).toEqual({ guard: null, source: null, receipt: null });
  });
  it("shows the guard and the source link when the guard address is set", () => {
    const l = mainnetLinks({ guard });
    expect(l.guard).toEqual({ address: guard, href: `https://basescan.org/address/${guard}` });
    expect(l.source).toEqual({ href: `https://basescan.org/address/${guard}#code` });
    expect(l.receipt).toBeNull();
  });
  it("shows the receipt link only when the transaction hash is set", () => {
    const l = mainnetLinks({ guard, protectTx: tx });
    expect(l.receipt).toEqual({ hash: tx, href: `https://basescan.org/tx/${tx}` });
    expect(mainnetLinks({ protectTx: tx }).receipt).toEqual({ hash: tx, href: `https://basescan.org/tx/${tx}` });
  });
  it("hides a value that is not an address or a hash, never a dead link", () => {
    expect(mainnetLinks({ guard: "0x123", protectTx: "0xabc" })).toEqual({ guard: null, source: null, receipt: null });
    expect(mainnetLinks({ guard: "TBD", protectTx: "filled at mainnet deploy" })).toEqual({ guard: null, source: null, receipt: null });
  });
});
