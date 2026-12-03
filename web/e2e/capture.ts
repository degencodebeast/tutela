import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test as base } from "@playwright/test";
import { redactSecrets } from "../lib/redactCapture";
import { rpcLog } from "./rpcLog";

const RPC = process.env.TUTELA_RPC_URL ?? "";
// Everything this file writes goes through this first: the fork source (BASE_RPC_URL, read here, never written) and any non-local URL
// are replaced before a byte reaches the disk. A fork error answer can name the source.
const redact = (text: string) => redactSecrets(text, process.env.BASE_RPC_URL ?? "");
async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(body.error.message);
  return body.result as T;
}

// The e2e `test`: the same as Playwright's, plus a record kept for every test. When a test fails it writes into its
// output folder (logs/test-results/<test>/, kept with the run's logs):
//   poll-log.json   every request the page made to its own server and to the fork, with start and end time (ms, UTC)
//                   and status; every console message and page error
//   writes.json     the receipt and the block (number and time) of every transaction the page sent through its wallet
//                   and of every write the test sent itself, with the time each was sent
//   page.aria.yml   the page's text as a screen reader sees it, and failure.png the page as it looked
// Everything written here is redacted first (lib/redactCapture.ts). Playwright's own trace (config: retain-on-failure) is written beside them.
type PollLine = { start: string; end: string | null; ms: number | null; what: string; status: number | string | null; answer?: string };

/** The page's requests that matter for a poll log: its own server's routes and the fork's JSON-RPC. No query, no address. */
function describeRequest(url: string, body: string | null): string | null {
  const u = new URL(url);
  if (url.startsWith(RPC)) {
    try {
      const parsed = JSON.parse(body ?? "") as { method?: string } | Array<{ method?: string }>;
      const methods = (Array.isArray(parsed) ? parsed : [parsed]).map((p) => p.method ?? "?");
      return `rpc ${methods.join(",")}`;
    } catch {
      return "rpc ?";
    }
  }
  if (u.pathname.startsWith("/api/")) return `page ${u.pathname.replace(/0x[0-9a-fA-F]{40}/g, ":address")}${u.search ? ` ?${[...u.searchParams.keys()].join("&")}` : ""}`;
  return null;
}

export const test = base.extend<{ failureCapture: void }>({
  failureCapture: [
    async ({ page }, use, testInfo) => {
      const polls: PollLine[] = [];
      const open = new Map<unknown, PollLine>();
      const console_: Array<{ at: string; text: string }> = [];
      page.on("request", (req) => {
        const what = describeRequest(req.url(), req.postData());
        if (what === null) return;
        const line: PollLine = { start: new Date().toISOString(), end: null, ms: null, what, status: null };
        open.set(req, line);
        polls.push(line);
      });
      const close = (req: unknown, status: number | string | null) => {
        const line = open.get(req);
        if (!line) return;
        line.end = new Date().toISOString();
        line.ms = Date.parse(line.end) - Date.parse(line.start);
        line.status = status;
        open.delete(req);
      };
      page.on("response", (res) => {
        const line = open.get(res.request());
        close(res.request(), res.status());
        // What a fork read answered, shortened ("null" for a receipt not yet mined): a hung wait shows whether the page was told.
        if (line && line.what.startsWith("rpc ")) void res.text().then((t) => {
          const clean = redact(t);
          line.answer = clean.length > 160 ? `${clean.slice(0, 160)}...` : clean;
        }, () => {});
      });
      page.on("requestfailed", (req) => close(req, `failed: ${req.failure()?.errorText ?? "unknown"}`));
      page.on("console", (m) => console_.push({ at: new Date().toISOString(), text: `${m.type()}: ${m.text()}` }));
      page.on("pageerror", (e) => console_.push({ at: new Date().toISOString(), text: `pageerror: ${e.message}` }));
      const rpcLogFrom = rpcLog.length;

      await use();

      if (testInfo.status === testInfo.expectedStatus) return;
      const dir = testInfo.outputDir;
      const put = (name: string, value: unknown) => writeFileSync(path.join(dir, name), redact(typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`));
      const attempt = async <T>(f: () => Promise<T>): Promise<T | string> => {
        try {
          return await f();
        } catch (err) {
          return `not captured: ${err instanceof Error ? err.message : String(err)}`;
        }
      };
      const hashes = await attempt(async () => await page.evaluate(() => (window as unknown as { __wallet: { hashes: string[] } }).__wallet.hashes));
      const receiptOf = async (hash: string) => {
        const receipt = await rpc<{ blockNumber: string; status: string; gasUsed: string } | null>("eth_getTransactionReceipt", [hash]);
        const block = receipt ? await rpc<{ timestamp: string; transactions: string[] }>("eth_getBlockByNumber", [receipt.blockNumber, false]) : null;
        return { hash, receipt, blockTime: block ? new Date(Number(BigInt(block.timestamp)) * 1000).toISOString() : null, blockTxCount: block?.transactions.length ?? null };
      };
      const walletWrites = Array.isArray(hashes) ? await Promise.all(hashes.map((h) => attempt(() => receiptOf(h)))) : hashes;
      const testWrites = await Promise.all(rpcLog.slice(rpcLogFrom).map(async (w) => ({ ...w, receipt: w.hash ? await attempt(() => receiptOf(w.hash as string)) : null })));
      const head = await attempt(async () => ({ at: new Date().toISOString(), blockNumber: BigInt(await rpc<string>("eth_blockNumber", [])).toString() }));
      mkdirSync(dir, { recursive: true });
      put("poll-log.json", { url: page.url(), polls, console: console_ });
      put("writes.json", { pageWallet: walletWrites, testSent: testWrites, head });
      put("page.aria.yml", await attempt(() => page.locator("body").ariaSnapshot()));
      await attempt(() => page.screenshot({ path: path.join(dir, "failure.png"), fullPage: true }));
    },
    { auto: true },
  ],
});
