import { realpathSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

/** The deepest folder that holds both paths. */
function commonAncestor(a: string, b: string): string {
  const pa = a.split(path.sep);
  const pb = b.split(path.sep);
  let i = 0;
  while (i < pa.length && i < pb.length && pa[i] === pb[i]) i++;
  return pa.slice(0, i).join(path.sep) || path.sep;
}

const webDir = import.meta.dirname;
// The page imports config/ and docs/ JSON from the repository root, so the root is the folder above web/.
// node_modules may be a link to a shared install (git worktrees); the root must also hold that folder.
const repoDir = path.dirname(webDir);
const modulesDir = path.dirname(realpathSync(path.join(webDir, "node_modules")));
const root = commonAncestor(repoDir, modulesDir);

// Both options carry the same folder: the bundler resolves the imports above web/ inside it, and the
// output trace (what a Vercel build ships) starts from it too.
// The test wallet (the page tests' injected wallets in place of Privy) is for fork builds on this computer only: a build with the
// mainnet config or on Vercel stops here. The flag is written into the build, so the server start check sees the same value.
// The rule is written here, not imported: Next loads this file on its own and a relative import is not found on every load path.
// lib/nextConfig.test.ts holds it to the same cases as lib/walletDriver.ts.
const testWallet = process.env.TUTELA_TEST_WALLET === "1" ? "1" : "0";
if (testWallet === "1" && (process.env.TUTELA_CONFIG === "config/tutela.mainnet.json" || process.env.VERCEL || process.env.VERCEL_ENV)) {
  throw new Error("TUTELA_TEST_WALLET=1 (the test wallet) is for fork builds on this computer only: never with the mainnet config, never on Vercel");
}

const nextConfig: NextConfig = {
  // Privy's card purchase screen (never opened here: wallet login only) loads @stripe/crypto, which adds Stripe's scripts when it is
  // evaluated. Every build takes a stand-in that fails loudly, so no Stripe code is built in.
  turbopack: { root, resolveAlias: { "@stripe/crypto": "./lib/shims/stripe-crypto.ts" } },
  outputFileTracingRoot: root,
  env: { TUTELA_TEST_WALLET: testWallet },
  // The docs site: a temporary (307) redirect, so the address can change. The only place the docs address is written. The region block still runs first (proxy.ts).
  redirects: async () => [{ source: "/docs", destination: "https://tutela-docs.gitbook.io/tutela", permanent: false }],
};

export default nextConfig;
