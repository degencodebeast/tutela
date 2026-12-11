"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { sendWaitsFor } from "@/lib/kept";
import { clearLoanOpened } from "@/lib/loanOpened";
import { useSiteWallet } from "./useSiteWallet";

const same = (a: string | null | undefined, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/**
 * Moves a wallet page when the header wallet changes, never at load. The borrow page follows the connected wallet: another wallet moves
 * it to /borrow/<that wallet>, Disconnect back to /borrow. The loan page moves only when it showed the connected wallet's own loan (anyone
 * may read any loan, so a disconnect leaves it). While a send for this address waits for its result the page stays, so its warning stays.
 */
export function FollowWallet({ address, page }: { address: string; page: "borrow" | "loan" }) {
  const router = useRouter();
  const { snap } = useSiteWallet();
  const account = snap.ready ? snap.account : undefined;
  const last = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (account === undefined) return;
    const before = last.current;
    last.current = account;
    if (before === undefined || before === account) return;
    // Another wallet: a loan-open mark from this tab's borrow no longer speaks for this page.
    clearLoanOpened(address);
    if (sendWaitsFor(address)) return;
    if (page === "borrow") {
      if (account === null) router.replace("/borrow");
      else if (!same(account, address)) router.replace(`/borrow/${account}`);
      return;
    }
    if (account !== null && same(before, address) && !same(account, address)) router.replace(`/loan/${account}`);
  }, [account, address, page, router]);
  return null;
}
