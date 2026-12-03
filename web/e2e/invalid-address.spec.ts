import { expect } from "@playwright/test";
import { test } from "./capture";

// A loading state must not turn a bad address into a 200: the address is checked before anything streams.
for (const route of ["/loan/notanaddress", "/borrow/notanaddress"]) {
  test(`${route} answers 404`, async ({ request }) => {
    const res = await request.get(route);
    expect(res.status()).toBe(404);
  });
}
