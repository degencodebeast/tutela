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
const nextConfig: NextConfig = {
  turbopack: { root },
  outputFileTracingRoot: root,
};

export default nextConfig;
