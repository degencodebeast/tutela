import { afterEach, describe, expect, it, vi } from "vitest";

const apiRequest = vi.fn();
vi.mock("@/lib/apiClient", () => ({ apiRequest: (...a: unknown[]) => apiRequest(...a) }));

import { GET } from "./[address]/route";

const address = "0x000000000000000000000000000000000000dEaD";
const call = (a = address) => GET(new Request(`http://page.test/api/guard/${a}`), { params: Promise.resolve({ address: a }) });

afterEach(() => apiRequest.mockReset());

describe("the guard route on the page server", () => {
  it("gives the Go server's answer for the address, never cached", async () => {
    apiRequest.mockResolvedValue(new Response(JSON.stringify({ status: { kind: "on" } })));
    const res = await call();
    expect(apiRequest).toHaveBeenCalledWith("guard", address);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ status: { kind: "on" } });
  });
  it("keeps the server's refusal, so the page knows that nothing was read", async () => {
    apiRequest.mockResolvedValue(new Response("{}", { status: 503 }));
    expect((await call()).status).toBe(503);
  });
  it("says 502 when the server does not answer", async () => {
    apiRequest.mockRejectedValue(new Error("fetch failed"));
    expect((await call()).status).toBe(502);
  });
  it("refuses a path that is not an address, without calling the server", async () => {
    expect((await call("0xabc")).status).toBe(400);
    expect(apiRequest).not.toHaveBeenCalled();
  });
});
