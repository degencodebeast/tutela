/** The parts of the browser's navigator that sharing uses. */
export type ShareNav = {
  share?: (data: { url: string }) => Promise<void>;
  clipboard?: { writeText: (text: string) => Promise<void> };
};

export type ShareResult = "shared" | "copied" | "failed" | "none";

/** True when the browser can share a link or copy one. Without both, the page shows no Share control. */
export function canShare(nav: ShareNav): boolean {
  return typeof nav.share === "function" || typeof nav.clipboard?.writeText === "function";
}

/**
 * Shares one link with the browser's own share, or copies it when there is none. It posts nothing anywhere.
 * "none" means the person closed the share sheet: no message.
 */
export async function shareLink(nav: ShareNav, url: string): Promise<ShareResult> {
  if (typeof nav.share === "function") {
    try {
      await nav.share({ url });
      return "shared";
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return "none";
    }
  }
  if (typeof nav.clipboard?.writeText !== "function") return "failed";
  try {
    await nav.clipboard.writeText(url);
    return "copied";
  } catch {
    return "failed";
  }
}

/** The line beside the Share button. */
export const SHARE_WARNING = "Only share a loan that's yours.";

/** The note after a share: null when the share sheet handled it or the person closed it. */
export function shareNote(result: ShareResult): string | null {
  if (result === "copied") return "Link copied.";
  if (result === "failed") return "We couldn't copy the link. Copy it from the address bar.";
  return null;
}
