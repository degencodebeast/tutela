"use client";

import { useEffect, useState } from "react";
import { canShare, shareLink, type ShareNav } from "@/lib/share";

/**
 * The Share button and its line. The button shows only where the browser can share or copy a link, so it never looks live
 * and does nothing. It sends this page's own link to the browser's share sheet or the clipboard, and posts nothing.
 */
export function ShareRow() {
  const [can, setCan] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => setCan(canShare(navigator as unknown as ShareNav)), []);

  async function onShare() {
    const result = await shareLink(navigator as unknown as ShareNav, window.location.href);
    setNote(result === "copied" ? "Link copied." : result === "failed" ? "The link could not be copied. Copy it from the address bar." : null);
  }

  return (
    <div className="t-share">
      {can ? (
        <>
          <button type="button" className="t-key" onClick={onShare}>
            Share
          </button>
          <span className="t-note">Share only your own loan.</span>
        </>
      ) : null}
      {note ? (
        <span className="t-note" role="status" data-testid="share-note">
          {note}
        </span>
      ) : null}
    </div>
  );
}
