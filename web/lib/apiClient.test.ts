import { afterEach, describe, expect, it, vi } from "vitest";
import { apiBase, apiRequest, apiRequestPlain, bearerHeaders } from "./apiClient";
import type { Address } from "./loanApi";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const address = "0x00000000000000000000000000000000000000a1" as Address;

describe("bearerHeaders", () => {
  it("sends Authorization: Bearer with the server-only token", () => {
    expect(bearerHeaders({ TUTELA_API_TOKEN: "tok-123" })).toEqual({ Authorization: "Bearer tok-123" });
  });
  it("throws when the token is missing or empty, so a call never goes out without it", () => {
    expect(() => bearerHeaders({})).toThrow("TUTELA_API_TOKEN");
    expect(() => bearerHeaders({ TUTELA_API_TOKEN: "" })).toThrow("TUTELA_API_TOKEN");
  });
  it("never sends the previous token", () => {
    const headers = bearerHeaders({ TUTELA_API_TOKEN: "new", TUTELA_API_TOKEN_PREVIOUS: "old" });
    expect(JSON.stringify(headers)).not.toContain("old");
  });
  it("does not keep the old custom header pair", () => {
    const headers = bearerHeaders({ TUTELA_API_TOKEN: "t", TUTELA_SECRET_HEADER: "x-tutela-secret", TUTELA_SECRET_VALUE: "v" });
    expect(Object.keys(headers)).toEqual(["Authorization"]);
  });
});

describe("apiRequest weekend", () => {
  it("calls the fixed weekend route with the address in its path and the bearer header", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "tok-123");
    vi.stubEnv("TUTELA_API_URL", "http://api.test:9");
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await apiRequest("weekend", address);
    const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0] as [string, RequestInit];
    expect(url).toBe(`http://api.test:9/api/weekend/${address}`);
    expect(init.headers).toEqual({ Authorization: "Bearer tok-123" });
    expect(init.redirect).toBe("error");
  });
});

describe("apiRequest", () => {
  it("calls the fixed route for each endpoint with the bearer header, no redirects, no cache and a timeout", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "tok-123");
    vi.stubEnv("TUTELA_API_URL", "http://api.test:9");
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await apiRequest("health", address);
    await apiRequest("loan", address);
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
    expect(calls.map(([url]) => url)).toEqual([`http://api.test:9/api/health/${address}`, `http://api.test:9/api/loan/${address}`]);
    for (const [, init] of calls) {
      expect(init.headers).toEqual({ Authorization: "Bearer tok-123" });
      expect(init.redirect).toBe("error");
      expect(init.cache).toBe("no-store");
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });
  it("calls the guard and after routes, with the query only on the after route", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "tok-123");
    vi.stubEnv("TUTELA_API_URL", "http://api.test:9");
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await apiRequest("guard", address);
    await apiRequest("after", address, undefined, new URLSearchParams({ action: "withdraw", reserve: "5", amount: "7" }));
    const urls = (fetchMock.mock.calls as unknown as [string, RequestInit][]).map(([url]) => url);
    expect(urls).toEqual([`http://api.test:9/api/guard/${address}`, `http://api.test:9/api/after/${address}?action=withdraw&reserve=5&amount=7`]);
  });
  it("calls the borrow route with the address in its path and no query", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "tok-123");
    vi.stubEnv("TUTELA_API_URL", "http://api.test:9");
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await apiRequest("borrow", address);
    const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0]!;
    expect(url).toBe(`http://api.test:9/api/borrow/${address}`);
    expect(init.headers).toEqual({ Authorization: "Bearer tok-123" });
    expect(init.redirect).toBe("error");
  });
  it("refuses an endpoint name or an address that is not on the fixed map", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "tok-123");
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(apiRequest("admin" as "loan", address)).rejects.toThrow();
    await expect(apiRequest("loan", "0xa1/../../admin" as Address)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("fails when no token is set, without calling the server", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "");
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(apiRequest("loan", address)).rejects.toThrow("TUTELA_API_TOKEN");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("times out a server that never answers", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "tok-123");
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "TimeoutError")));
    }));
    await expect(apiRequest("loan", address, 20)).rejects.toThrow();
  });
});

describe("apiBase", () => {
  it("defaults to the local server", () => {
    vi.stubEnv("TUTELA_API_URL", "");
    expect(apiBase({})).toBe("http://127.0.0.1:8080");
  });
});

describe("apiRequestPlain", () => {
  it("calls the gap route with no address, the bearer header, no redirects and a timeout", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "tok-9");
    vi.stubEnv("TUTELA_API_URL", "http://api.test:9");
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await apiRequestPlain("gap");
    const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0]!;
    expect(url).toBe("http://api.test:9/api/gap");
    expect(init.headers).toEqual({ Authorization: "Bearer tok-9" });
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it("refuses a name that is not on the plain map, and a missing token, without a call", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "tok-9");
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(apiRequestPlain("admin" as "gap")).rejects.toThrow();
    vi.stubEnv("TUTELA_API_TOKEN", "");
    await expect(apiRequestPlain("gap")).rejects.toThrow("TUTELA_API_TOKEN");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the call limit follows the mode of the shared config", () => {
  async function limitFor(config: string | undefined): Promise<number | undefined> {
    vi.stubEnv("TUTELA_API_TOKEN", "tok");
    vi.stubEnv("TUTELA_API_URL", "http://api.test:9");
    if (config === undefined) vi.stubEnv("TUTELA_CONFIG", undefined as unknown as string);
    else vi.stubEnv("TUTELA_CONFIG", config);
    const spy = vi.spyOn(AbortSignal, "timeout");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    await apiRequest("guard", address);
    const ms = spy.mock.calls[0]?.[0];
    spy.mockRestore();
    return ms;
  }
  it("is 10 s on mainnet", async () => {
    expect(await limitFor("config/tutela.mainnet.json")).toBe(10_000);
  });
  it("is 30 s in fork mode (the default config), where a cold fork read can pass 10 s", async () => {
    expect(await limitFor(undefined)).toBe(30_000);
  });
  it("is 30 s in fork mode for the address-less routes too", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "tok");
    vi.stubEnv("TUTELA_API_URL", "http://api.test:9");
    vi.stubEnv("TUTELA_CONFIG", "config/tutela.json");
    const spy = vi.spyOn(AbortSignal, "timeout");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    await apiRequestPlain("gap");
    expect(spy.mock.calls[0]?.[0]).toBe(30_000);
    spy.mockRestore();
  });
  it("an explicit limit from the caller still wins", async () => {
    vi.stubEnv("TUTELA_API_TOKEN", "tok");
    vi.stubEnv("TUTELA_API_URL", "http://api.test:9");
    vi.stubEnv("TUTELA_CONFIG", "config/tutela.json");
    const spy = vi.spyOn(AbortSignal, "timeout");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    await apiRequest("guard", address, 1234);
    expect(spy.mock.calls[0]?.[0]).toBe(1234);
    spy.mockRestore();
  });
});
