/** The mainnet values the judge page may link to. Each is absent until the mainnet deploy. */
export type MainnetValues = { guard?: string; protectTx?: string };

export type MainnetLinks = {
  guard: { address: string; href: string } | null;
  source: { href: string } | null;
  receipt: { hash: string; href: string } | null;
};

const BASESCAN = "https://basescan.org";
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

/** A link exists only when its value is a well-formed address or hash. Anything else gives no link, never a dead one. */
export function mainnetLinks(values: MainnetValues): MainnetLinks {
  const guard = values.guard !== undefined && ADDRESS.test(values.guard) ? values.guard : null;
  const tx = values.protectTx !== undefined && HASH.test(values.protectTx) ? values.protectTx : null;
  return {
    guard: guard === null ? null : { address: guard, href: `${BASESCAN}/address/${guard}` },
    source: guard === null ? null : { href: `${BASESCAN}/address/${guard}#code` },
    receipt: tx === null ? null : { hash: tx, href: `${BASESCAN}/tx/${tx}` },
  };
}
