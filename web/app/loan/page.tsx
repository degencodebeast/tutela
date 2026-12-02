import { redirect } from "next/navigation";
import { readSharedConfig } from "@/lib/sharedConfig";
import { NotDeployed } from "./NotDeployed";

/** The start page's form lands here; the loan's own link carries the address in its path. */
export default async function LoanFormTarget({ searchParams }: { searchParams: Promise<{ address?: string }> }) {
  if (!(await readSharedConfig()).guardDeployed) return <NotDeployed />;
  const { address } = await searchParams;
  redirect(address ? `/loan/${encodeURIComponent(address.trim())}` : "/");
}
