import { afterEach, describe, expect, it, vi } from "vitest";

const apiRequest = vi.fn();
vi.mock("@/lib/apiClient", () => ({ apiRequest: (...a: unknown[]) => apiRequest(...a) }));

import { GET } from "./[address]/route";

const address = "0x000000000000000000000000000000000000dEaD";
const call = (query: string) => GET(new Request(`http://page.test/api/estimate/${address}?${query}`), { params: Promise.resolve({ address }) });

afterEach(() => apiRequest.mockReset());

describe("the estimate route on the page server", () => {
  it("passes reserve, trigger and target to the Go server, and nothing else", async () => {
    apiRequest.mockResolvedValue(new Response(JSON.stringify({ stockSymbol: "NVDAc" })));
    await call("reserve=5&trigger=1150000000000000000&target=1250000000000000000&secret=x");
    expect(apiRequest.mock.calls[0]![0]).toBe("estimate");
    expect((apiRequest.mock.calls[0]![3] as URLSearchParams).toString()).toBe("reserve=5&trigger=1150000000000000000&target=1250000000000000000");
  });
  it("passes the typed allowance on, and none when the caller sent none", async () => {
    apiRequest.mockResolvedValue(new Response("{}"));
    await call("reserve=5&trigger=1&target=2&allowance=1000000");
    expect((apiRequest.mock.calls[0]![3] as URLSearchParams).get("allowance")).toBe("1000000");
    await call("reserve=5&trigger=1&target=2");
    expect((apiRequest.mock.calls[1]![3] as URLSearchParams).has("allowance")).toBe(false);
  });
  it("refuses a path that is not an address, without calling the server", async () => {
    const res = await GET(new Request("http://page.test/x"), { params: Promise.resolve({ address: "0xabc" }) });
    expect(res.status).toBe(400);
    expect(apiRequest).not.toHaveBeenCalled();
  });
});
