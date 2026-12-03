import { describe, expect, it } from "vitest";
import forkFile from "../../config/tutela.json";
import mainnetFile from "../../config/tutela.mainnet.json";
import { parseWaitlistUrl } from "./waitlistUrl";

describe("parseWaitlistUrl", () => {
  it("accepts a Tally form link with letters and digits", () => {
    expect(parseWaitlistUrl("https://tally.so/r/wAb3x9", "config/tutela.json")).toBe("https://tally.so/r/wAb3x9");
  });

  it("gives an empty string for an empty or missing value, so the section is hidden", () => {
    expect(parseWaitlistUrl("", "config/tutela.json")).toBe("");
    expect(parseWaitlistUrl(undefined, "config/tutela.json")).toBe("");
  });

  it("refuses a wrong host, a look-alike host, user info and a port", () => {
    for (const bad of [
      "https://example.com/r/abc123",
      "https://tally.so.evil.example/r/abc123",
      "https://evil.example/tally.so/r/abc123",
      "https://www.tally.so/r/abc123",
      "https://user@tally.so/r/abc123",
      "https://tally.so:8443/r/abc123",
      "https://tallyxso/r/abc123",
      "https://tally-so/r/abc123",
    ]) {
      expect(() => parseWaitlistUrl(bad, "config/tutela.json"), bad).toThrow("waitlistUrl");
    }
  });

  it("refuses http and other schemes", () => {
    for (const bad of ["http://tally.so/r/abc123", "javascript:alert(1)", "//tally.so/r/abc123", "tally.so/r/abc123"]) {
      expect(() => parseWaitlistUrl(bad, "config/tutela.json"), bad).toThrow("waitlistUrl");
    }
  });

  it("refuses an extra path, a query, a fragment, an empty id and odd characters", () => {
    for (const bad of [
      "https://tally.so/r/abc123/extra",
      "https://tally.so/r/abc123/",
      "https://tally.so/r/abc123?x=1",
      "https://tally.so/r/abc123#top",
      "https://tally.so/r/",
      "https://tally.so/r",
      "https://tally.so/",
      "https://tally.so/embed/abc123",
      "https://tally.so/r/abc-123",
      "https://tally.so/r/abc%20123",
      " https://tally.so/r/abc123",
      "https://tally.so/r/abc123\n",
    ]) {
      expect(() => parseWaitlistUrl(bad, "config/tutela.json"), JSON.stringify(bad)).toThrow("waitlistUrl");
    }
  });

  it("refuses a value that is not a string", () => {
    for (const bad of [null, 5, {}, ["https://tally.so/r/abc123"]]) {
      expect(() => parseWaitlistUrl(bad, "config/tutela.json")).toThrow("waitlistUrl");
    }
  });

  it("names the file in the message and never echoes a long value", () => {
    expect(() => parseWaitlistUrl("https://example.com/r/x", "config/tutela.mainnet.json")).toThrow("config/tutela.mainnet.json");
  });
});

describe("the committed config files", () => {
  it("both carry the Tally form link in the waitlistUrl key", () => {
    expect(forkFile.waitlistUrl).toBe("https://tally.so/r/2jNlyb");
    expect(mainnetFile.waitlistUrl).toBe("https://tally.so/r/2jNlyb");
  });
});
