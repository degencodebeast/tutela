import type { Page } from "@playwright/test";
import { isWrite, rpcLog } from "./rpcLog";

// The page tests' browser wallet and fork RPC helper, shared by the loan page and the borrow screen specs.
// The fork of the ticket: page-path.sh exports its address from FORK_PORT.
// Checked when a fork call is made, not on import: Playwright loads every spec file, and the stub-only specs (header wallet, the
// region step) run with no fork.
export const RPC = process.env.TUTELA_RPC_URL ?? "";
const NO_FORK = "TUTELA_RPC_URL is not set: run this spec through scripts/page-path.sh (it sets the fork address from FORK_PORT)";

export async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const entry: (typeof rpcLog)[number] | null = isWrite.test(method) ? { at: new Date().toISOString(), method } : null;
  if (entry) rpcLog.push(entry);
  try {
    const result = await call<T>(method, params);
    if (entry && method === "eth_sendTransaction" && typeof result === "string") entry.hash = result;
    return result;
  } catch (err) {
    if (entry) entry.error = err instanceof Error ? err.message : String(err);
    throw err;
  }
}

async function call<T>(method: string, params: unknown[]): Promise<T> {
  if (!RPC) throw new Error(NO_FORK);
  const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(body.error.message);
  return body.result as T;
}

/** How the stub wallet shows itself. The default is one wallet on window.ethereum that does not announce itself (an older wallet). */
export type WalletLook = {
  /** Announce it with EIP-6963 under this name and rdns. */
  announce?: { name: string; rdns: string };
  /**
   * Put it on window.ethereum (default true). A second wallet sets false. "lock" defines the property so it cannot be changed (as some
   * extensions do); "fight" then tries to define it again and throws "Cannot redefine property: ethereum", as a second extension does.
   */
  inject?: boolean | "lock" | "fight";
  /** Where its state lives on window (default "__wallet"); a second wallet needs its own. */
  key?: string;
  /** Its chain to start with, as hex; the default asks the fork. A switch then sets it to the asked chain. */
  chain?: string;
  /** Remember the shared account over a reload, as a real wallet does (default false: each page load starts unshared). */
  remember?: boolean;
  /** Answer eth_accounts this many ms late, as a slow wallet or Privy loading does. */
  slowAccounts?: number;
};

/** A wallet for the page: it signs and sends on Anvil as `account`, and can be told to reject, fail or sit on another chain. */
export async function installWallet(page: Page, account: string, look: WalletLook = {}) {
  await page.addInitScript(
    ({ account, rpc, look }) => {
      const key = look.key ?? "__wallet";
      const shared = () => {
        try {
          return look.remember === true && localStorage.getItem(`${key}:shared`) === "1";
        } catch {
          return false;
        }
      };
      const handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
      const state = {
        rejectNext: false,
        failNext: false,
        // While true the wallet's node does not answer for a receipt: a sent transaction stays unknown to the page.
        hideReceipts: false,
        chain: (look.chain ?? null) as string | null,
        // A network switch that happens right after the next signature or transaction, as a user switching in the wallet would.
        chainAfterSign: null as string | null,
        chainAfterSend: null as string | null,
        signed: 0,
        hashes: [] as string[],
        accounts: shared(), // like a real wallet: no account is shared until the user connects
        // The account it shares; a test changes it, then emits accountsChanged with it, as a user picking another account does.
        account,
        // The account that the next wallet_requestPermissions picks (the wallet's own account list); null keeps the account.
        pickNext: null as string | null,
        // Every method the page asked, in order.
        asked: [] as string[],
        emit: (event: string, ...args: unknown[]) => (handlers[event] ?? []).forEach((f) => f(...args)),
      };
      (window as unknown as Record<string, unknown>)[key] = state;
      const forward = async (method: string, params: unknown[]) => {
        const res = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
        const body = await res.json();
        if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code, data: body.error.data });
        return body.result;
      };
      const provider = {
        async request({ method, params }: { method: string; params?: unknown[] }) {
          const p = params ?? [];
          state.asked.push(method);
          switch (method) {
            case "eth_getTransactionReceipt":
              if (state.hideReceipts) throw Object.assign(new Error("The node does not answer."), { code: -32000 });
              return forward(method, p);
            case "eth_requestAccounts":
              if (state.rejectNext) {
                state.rejectNext = false;
                throw Object.assign(new Error("User rejected the request."), { code: 4001 });
              }
              state.accounts = true;
              if (look.remember) localStorage.setItem(`${key}:shared`, "1");
              return [state.account];
            case "wallet_requestPermissions":
              if (state.rejectNext) {
                state.rejectNext = false;
                throw Object.assign(new Error("User rejected the request."), { code: 4001 });
              }
              if (state.pickNext) state.account = state.pickNext;
              state.pickNext = null;
              state.accounts = true;
              if (look.remember) localStorage.setItem(`${key}:shared`, "1");
              return [{ parentCapability: "eth_accounts" }];
            case "wallet_revokePermissions":
              state.accounts = false;
              if (look.remember) localStorage.removeItem(`${key}:shared`);
              return null;
            case "eth_accounts":
              if (look.slowAccounts) await new Promise((r) => setTimeout(r, look.slowAccounts));
              return state.accounts ? [state.account] : [];
            case "eth_chainId":
              return state.chain ?? (await forward("eth_chainId", []));
            case "wallet_switchEthereumChain":
              state.chain = look.chain === undefined ? null : (p[0] as { chainId: string }).chainId;
              return null;
            case "eth_signTypedData_v4":
              if (state.rejectNext) {
                state.rejectNext = false;
                throw Object.assign(new Error("User rejected the request."), { code: 4001 });
              }
              state.signed += 1;
              const signature = await forward(method, p);
              if (state.chainAfterSign) {
                state.chain = state.chainAfterSign;
                state.chainAfterSign = null;
              }
              return signature;
            case "eth_sendTransaction": {
              if (state.rejectNext) {
                state.rejectNext = false;
                throw Object.assign(new Error("User rejected the request."), { code: 4001 });
              }
              if (state.failNext) {
                state.failNext = false;
                // A refusal before the send. After any other error the page cannot know whether it was sent.
                throw Object.assign(new Error("insufficient funds for gas * price + value"), { code: -32000 });
              }
              // Anvil's estimate on a copy of Base can come out short for the spoke's calls, so send a fixed limit.
              const tx = { gas: "0x2dc6c0", ...(p[0] as object) };
              const hash = (await forward(method, [tx])) as string;
              state.hashes.push(hash);
              if (state.chainAfterSend) {
                state.chain = state.chainAfterSend;
                state.chainAfterSend = null;
              }
              return hash;
            }
            default:
              return forward(method, p);
          }
        },
        on(event: string, f: (...args: unknown[]) => void) {
          (handlers[event] ??= []).push(f);
        },
        removeListener(event: string, f: (...args: unknown[]) => void) {
          handlers[event] = (handlers[event] ?? []).filter((g) => g !== f);
        },
      };
      if (look.announce) {
        // EIP-6963: the wallet announces itself on load and again at each request of the page.
        const a = look.announce;
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#${key === "__wallet" ? "0052FF" : "F5B946"}"/></svg>`;
        const info = Object.freeze({ uuid: `${key}-uuid`, name: a.name, rdns: a.rdns, icon: `data:image/svg+xml,${encodeURIComponent(svg)}` });
        const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
        window.addEventListener("eip6963:requestProvider", announce);
        announce();
      }
      // Last, as a second extension's define throws here ("Cannot redefine property: ethereum") and ends this script.
      if (look.inject === "lock" || look.inject === "fight") Object.defineProperty(window, "ethereum", { value: provider, configurable: false, writable: false });
      else if (look.inject !== false) (window as unknown as { ethereum: unknown }).ethereum = provider;
    },
    { account, rpc: RPC, look },
  );
}

export type WalletState = { asked: string[]; accounts: boolean; account: string; pickNext: string | null; rejectNext: boolean; failNext: boolean; hideReceipts: boolean; chain: string | null; chainAfterSign: string | null; chainAfterSend: string | null; signed: number; hashes: string[]; emit: (event: string, ...args: unknown[]) => void };
export const wallet = (page: Page) => page.evaluate(() => (window as unknown as { __wallet: WalletState }).__wallet);
export const setWallet = (page: Page, patch: Partial<WalletState>) =>
  page.evaluate((p) => void Object.assign((window as unknown as { __wallet: WalletState }).__wallet, p), patch);

/** The state of a wallet installed under another `key`. */
export const walletAt = (page: Page, key: string) => page.evaluate((k) => (window as unknown as Record<string, WalletState>)[k] as WalletState, key);

/** Connects with the header's button: the site's one wallet. A page may show a second "Connect wallet" in its own form. */
export async function connectInHeader(page: Page, account: string) {
  await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
  await page.getByTestId("wallet-chip").filter({ hasText: account.slice(0, 6) }).waitFor();
}

/**
 * Records, from the first byte of the page, every text the page shows while the header's wallet is not ready yet. A wallet page must
 * show only a neutral "Checking your wallet" state then, never a connect step nor a page for no wallet.
 */
export async function recordBeforeReady(page: Page) {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __beforeReady: string[] }).__beforeReady = seen;
    const look = () => {
      const head = document.querySelector('[data-testid="header-wallet"]');
      if (head?.getAttribute("data-ready") === "true") return;
      if (document.body) seen.push(document.body.innerText);
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });
}

export async function textsBeforeReady(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __beforeReady: string[] }).__beforeReady);
}

/** A wallet the user chose on this site earlier: the site remembers it and the wallet still shares the account. Call it before installWallet. */
export async function chosenBefore(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("tutela:wallet", JSON.stringify({ rdns: "injected" }));
    localStorage.setItem("__wallet:shared", "1");
  });
}
