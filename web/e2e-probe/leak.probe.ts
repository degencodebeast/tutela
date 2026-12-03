import { expect } from "@playwright/test";
import { test } from "../e2e/capture";

// Fails on purpose. The page asks the fork's address; the answer is the error text Anvil gives when its upstream fails, which names the
// fork source (BASE_RPC_URL, a fake value set by the probe script). The text reaches the page, the trace, the page snapshot, the error
// message and the reporter. scripts/capture-probe.test.sh then counts what is left in the output folders.
test("a fork error answer that names the fork source reaches the capture", async ({ page }) => {
  const rpc = process.env.TUTELA_RPC_URL ?? "";
  const source = process.env.BASE_RPC_URL ?? "";
  await page.route((url) => url.href.startsWith(rpc), (route) =>
    route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: `Failed to get transaction: Transport error (Fork Error): error sending request for url (${source})` } }),
    }),
  );
  await page.setContent("<main><p id='answer'>waiting</p></main>");
  const text = await page.evaluate(async (url) => {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: ["0x" + "ab".repeat(32)] }) });
    const body = await res.text();
    document.getElementById("answer")!.textContent = body;
    return body;
  }, rpc);
  expect(text).toBe("this expectation fails on purpose");
});
