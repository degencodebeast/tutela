import type { Page } from "@playwright/test";
import { isWrite, rpcLog } from "./rpcLog";

// The page tests' browser wallet and fork RPC helper, shared by the loan page and the borrow screen specs.
// The fork of the ticket: page-path.sh exports its address from FORK_PORT.
export const RPC = process.env.TUTELA_RPC_URL ?? "";
if (!RPC) throw new Error("TUTELA_RPC_URL is not set: run this spec through scripts/page-path.sh (it sets the fork address from FORK_PORT)");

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
  const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(body.error.message);
  return body.result as T;
}

/** A wallet for the page: it signs and sends on Anvil as `account`, and can be told to reject, fail or sit on another chain. */
export async function installWallet(page: Page, account: string) {
  await page.addInitScript(
    ({ account, rpc }) => {
      const handlers: Record<string, Array<() => void>> = {};
      const state = {
        rejectNext: false,
        failNext: false,
        // While true the wallet's node does not answer for a receipt: a sent transaction stays unknown to the page.
        hideReceipts: false,
        chain: null as string | null,
        // A network switch that happens right after the next signature or transaction, as a user switching in the wallet would.
        chainAfterSign: null as string | null,
        chainAfterSend: null as string | null,
        signed: 0,
        hashes: [] as string[],
        accounts: false, // like a real wallet: no account is shared until the user connects
        emit: (event: string) => (handlers[event] ?? []).forEach((f) => f()),
      };
      (window as unknown as { __wallet: typeof state }).__wallet = state;
      const forward = async (method: string, params: unknown[]) => {
        const res = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
        const body = await res.json();
        if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code, data: body.error.data });
        return body.result;
      };
      (window as unknown as { ethereum: unknown }).ethereum = {
        async request({ method, params }: { method: string; params?: unknown[] }) {
          const p = params ?? [];
          switch (method) {
            case "eth_getTransactionReceipt":
              if (state.hideReceipts) throw Object.assign(new Error("The node does not answer."), { code: -32000 });
              return forward(method, p);
            case "eth_requestAccounts":
              state.accounts = true;
              return [account];
            case "eth_accounts":
              return state.accounts ? [account] : [];
            case "eth_chainId":
              return state.chain ?? (await forward("eth_chainId", []));
            case "wallet_switchEthereumChain":
              state.chain = null;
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
        on(event: string, f: () => void) {
          (handlers[event] ??= []).push(f);
        },
        removeListener(event: string, f: () => void) {
          handlers[event] = (handlers[event] ?? []).filter((g) => g !== f);
        },
      };
    },
    { account, rpc: RPC },
  );
}

export type WalletState = { rejectNext: boolean; failNext: boolean; hideReceipts: boolean; chain: string | null; chainAfterSign: string | null; chainAfterSend: string | null; signed: number; hashes: string[]; emit: (event: string) => void };
export const wallet = (page: Page) => page.evaluate(() => (window as unknown as { __wallet: WalletState }).__wallet);
export const setWallet = (page: Page, patch: Partial<WalletState>) =>
  page.evaluate((p) => void Object.assign((window as unknown as { __wallet: WalletState }).__wallet, p), patch);

