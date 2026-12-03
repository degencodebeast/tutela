import { expect } from "@playwright/test";
import { test } from "./capture";

// Off the host (no VERCEL), a client-sent country header must never count.
// Run: TUTELA_DEV_COUNTRY=DE npx playwright test e2e/gate.spec.ts
const country = process.env.TUTELA_DEV_COUNTRY;

test("a forged country header does not open borrow off the host", async ({ request }) => {
  const res = await request.get("/api/gate?action=borrow", { headers: { "x-vercel-ip-country": "DE" } });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.allowed).toBe(country === "DE");
});

test("a forged US header does not close repay", async ({ request }) => {
  const res = await request.get("/api/gate?action=repay", { headers: { "x-vercel-ip-country": "US" } });
  expect((await res.json()).allowed).toBe(true);
});

test("with no dev country the gate fails closed even for a forged allowed country", async ({ request }) => {
  test.skip(country !== undefined, "needs TUTELA_DEV_COUNTRY unset");
  const res = await request.get("/api/gate?action=setup", { headers: { "x-vercel-ip-country": "DE" } });
  expect(res.status()).toBe(403); // the whole site is closed when the country is unknown
});
