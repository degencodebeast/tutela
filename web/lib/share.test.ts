import { describe, expect, it, vi } from "vitest";
import { canShare, shareLink, SHARE_WARNING, shareNote } from "./share";

describe("shareLink", () => {
  it("uses the browser's own share when it has one, and says nothing else", async () => {
    const share = vi.fn(async () => undefined);
    const writeText = vi.fn();
    expect(await shareLink({ share, clipboard: { writeText } }, "https://x.test/health/0x1")).toBe("shared");
    expect(share).toHaveBeenCalledWith({ url: "https://x.test/health/0x1" });
    expect(writeText).not.toHaveBeenCalled();
  });
  it("says nothing when the person closes the share sheet", async () => {
    const share = vi.fn(async () => {
      throw new DOMException("closed", "AbortError");
    });
    expect(await shareLink({ share }, "u")).toBe("none");
  });
  it("copies the link when there is no share", async () => {
    const writeText = vi.fn(async () => undefined);
    expect(await shareLink({ clipboard: { writeText } }, "u")).toBe("copied");
    expect(writeText).toHaveBeenCalledWith("u");
  });
  it("copies the link when the share fails for another reason", async () => {
    const writeText = vi.fn(async () => undefined);
    const share = vi.fn(async () => {
      throw new Error("no");
    });
    expect(await shareLink({ share, clipboard: { writeText } }, "u")).toBe("copied");
  });
  it("reports a failed copy", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("denied");
    });
    expect(await shareLink({ clipboard: { writeText } }, "u")).toBe("failed");
  });
  it("knows whether the browser can share or copy at all", () => {
    expect(canShare({})).toBe(false);
    expect(canShare({ share: async () => undefined })).toBe(true);
    expect(canShare({ clipboard: { writeText: async () => undefined } })).toBe(true);
  });
});

describe("the share words", () => {
  it("warn before sharing and say plainly when the copy failed", () => {
    expect(SHARE_WARNING).toBe("Only share a loan that's yours.");
    expect(shareNote("copied")).toBe("Link copied.");
    expect(shareNote("failed")).toBe("We couldn't copy the link. Copy it from the address bar.");
  });
});
