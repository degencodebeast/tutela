"use client";

import { useState } from "react";

/** A Copy button for an address shown in its short form: it copies the full address and says so. */
export function CopyAddressButton({ address }: { address: string }) {
  const [said, setSaid] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setSaid("Address copied.");
    } catch {
      setSaid(`Could not copy. The address is ${address}.`);
    }
  }
  return (
    <>
      <button type="button" className="t-copy" aria-label="Copy the address" onClick={copy}>
        Copy
      </button>
      <span className="t-sr" role="status">
        {said}
      </span>
    </>
  );
}
