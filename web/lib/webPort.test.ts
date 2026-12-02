import { describe, expect, it } from "vitest";
import { webBaseUrl, webPort } from "./webPort";

describe("webPort", () => {
  it("is 3000 when unset or empty (the 8545 fork)", () => {
    expect(webPort(undefined)).toBe(3000);
    expect(webPort("")).toBe(3000);
  });
  it("accepts 3000 to 3099, the web port of fork 8600 to 8699 (3000 + N)", () => {
    expect(webPort("3000")).toBe(3000);
    expect(webPort("3029")).toBe(3029);
    expect(webPort("3099")).toBe(3099);
  });
  it.each(["3100", "2999", "03029", " 3029", "3029 ", "+3029", "0xbd5", "3029@example.com", "1@example.com", "a[$(x)]"])(
    "refuses %j",
    (v) => {
      expect(() => webPort(v)).toThrow(/TUTELA_WEB_PORT/);
    },
  );
  it("builds the base URL with the host written in code", () => {
    expect(webBaseUrl("3029")).toBe("http://127.0.0.1:3029");
    expect(() => webBaseUrl("1@example.com")).toThrow();
  });
});
