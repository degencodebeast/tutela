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
// node_modules may be a link to a shared install (git worktrees); Turbopack must see both folders.
const modulesDir = path.dirname(realpathSync(path.join(webDir, "node_modules")));

const nextConfig: NextConfig = {
  turbopack: { root: commonAncestor(webDir, modulesDir) },
};

export default nextConfig;
