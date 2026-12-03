import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { apiBase, apiRequest, apiRequestPlain, bearerHeaders } from "./apiClient";
import type { Address } from "./loanApi";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// The first call that needs a default limit asks the server for its mode once and keeps the answer. Take that call here, so
// the tests below see one fetch per request. The mode tests at the end start from a fresh module.
beforeAll(async () => {
  vi.stubEnv("TUTELA_API_TOKEN", "tok");
  vi.stubEnv("TUTELA_API_URL", "http://api.test:9");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { headers: { "x-tutela-mode": "mainnet" } })));
  await apiRequestPlain("gap");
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

describe("the call limit follows the mode the Go server reports", () => {
  type Mock = ReturnType<typeof vi.fn>;
  async function fresh() {
    vi.resetModules();
    return import("./apiClient");
  }
  function server(mode: string | null, probeFails = false): Mock {
    return vi.fn(async (url: string) => {
      if (String(url).endsWith("/api/gap") && probeFails) throw new Error("down");
      return new Response("{}", { headers: mode === null ? {} : { "x-tutela-mode": mode } });
    });
  }
  function limits(spy: ReturnType<typeof vi.spyOn>): number[] {
    return (spy.mock.calls as unknown as number[][]).map((c) => c[0]!);
  }
  function setup() {
    vi.stubEnv("TUTELA_API_TOKEN", "tok");
    vi.stubEnv("TUTELA_API_URL", "http://api.test:9");
    return vi.spyOn(AbortSignal, "timeout");
  }
  it("is 10 s when the server reports mainnet", async () => {
    const spy = setup();
    vi.stubGlobal("fetch", server("mainnet"));
    await (await fresh()).apiRequest("guard", address);
    expect(limits(spy).at(-1)).toBe(10_000);
    spy.mockRestore();
  });
  it("is 30 s when the server reports fork mode, whatever the page's own config says", async () => {
    const spy = setup();
    vi.stubEnv("TUTELA_CONFIG", "config/tutela.mainnet.json");
    vi.stubGlobal("fetch", server("fork"));
    await (await fresh()).apiRequest("guard", address);
    expect(limits(spy).at(-1)).toBe(30_000);
    spy.mockRestore();
  });
  it("is 10 s when the server says nothing about its mode, or the probe fails (a page that forgot its config never gets 30 s)", async () => {
    for (const f of [server(null), server("fork", true)]) {
      const spy = setup();
      vi.stubGlobal("fetch", f);
      await (await fresh()).apiRequest("guard", address);
      expect(limits(spy).at(-1)).toBe(10_000);
      spy.mockRestore();
    }
  });
  it("asks the server once and keeps the answer", async () => {
    const spy = setup();
    const f = server("fork");
    vi.stubGlobal("fetch", f);
    const client = await fresh();
    await client.apiRequest("guard", address);
    await client.apiRequest("loan", address);
    await client.apiRequestPlain("gap");
    const probes = f.mock.calls.filter((c) => String(c[0]).endsWith("/api/gap")).length;
    expect(probes).toBe(2); // one probe, plus the caller's own gap call
    expect(limits(spy).slice(-3)).toEqual([30_000, 30_000, 30_000]);
    spy.mockRestore();
  });
  it("an explicit limit from the caller wins and needs no probe", async () => {
    const spy = setup();
    const f = server("fork");
    vi.stubGlobal("fetch", f);
    await (await fresh()).apiRequest("guard", address, 1234);
    expect(limits(spy)).toEqual([1234]);
    expect(f).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
