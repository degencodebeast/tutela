import { describe, expect, it } from "vitest";
import { secretHeaders } from "./serverSecret";

describe("secretHeaders", () => {
  it("builds the header from the server-only environment values", () => {
    const env = { TUTELA_SECRET_HEADER: "x-tutela-secret", TUTELA_SECRET_VALUE: "abc" };
    expect(secretHeaders(env)).toEqual({ "x-tutela-secret": "abc" });
  });
  it("throws when the name or value is missing, so a call never goes out without it", () => {
    expect(() => secretHeaders({ TUTELA_SECRET_HEADER: "x" })).toThrow();
    expect(() => secretHeaders({ TUTELA_SECRET_VALUE: "x" })).toThrow();
    expect(() => secretHeaders({})).toThrow();
  });
});
