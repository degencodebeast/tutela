import { afterEach, describe, expect, it, vi } from "vitest";

const apiRequest = vi.fn();
vi.mock("@/lib/apiClient", () => ({ apiRequest: (...a: unknown[]) => apiRequest(...a) }));

import { GET } from "./[address]/route";

const address = "0x000000000000000000000000000000000000dEaD";
const call = (query: string) => GET(new Request(`http://page.test/api/after/${address}?${query}`), { params: Promise.resolve({ address }) });

afterEach(() => apiRequest.mockReset());

describe("the after route on the page server", () => {
  it("passes the deposit leg of a borrow to the Go server, encoded", async () => {
    apiRequest.mockResolvedValue(new Response(JSON.stringify({ now: "", after: "1.5", allowed: true })));
    await call("action=borrow&reserve=7&amount=25&depositReserve=5&depositAmount=7");
    const query = apiRequest.mock.calls[0]![3] as URLSearchParams;
    expect(query.toString()).toBe("action=borrow&reserve=7&amount=25&depositReserve=5&depositAmount=7");
  });
  it("sends no deposit keys when the caller sent none", async () => {
    apiRequest.mockResolvedValue(new Response("{}"));
    await call("action=borrow&reserve=7&amount=25");
    const query = apiRequest.mock.calls[0]![3] as URLSearchParams;
    expect(query.has("depositReserve")).toBe(false);
    expect(query.has("depositAmount")).toBe(false);
  });
  it("refuses a path that is not an address, without calling the server", async () => {
    const res = await GET(new Request("http://page.test/x"), { params: Promise.resolve({ address: "0xabc" }) });
    expect(res.status).toBe(400);
    expect(apiRequest).not.toHaveBeenCalled();
  });
});
