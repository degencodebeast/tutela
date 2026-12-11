import { plainInside } from "./plainRefusal";
import {
  concatHex,
  createPublicClient,
  BaseError,
  ChainMismatchError,
  createWalletClient,
  custom,
  defineChain,
  ExecutionRevertedError,
  FeeCapTooHighError,
  FeeCapTooLowError,
  InsufficientFundsError,
  IntrinsicGasTooHighError,
  IntrinsicGasTooLowError,
  MethodNotFoundRpcError,
  MethodNotSupportedRpcError,
  TipAboveFeeCapError,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  TransactionTypeNotSupportedError,
  UnauthorizedProviderError,
  UnsupportedProviderMethodError,
  encodeFunctionData,
  getAddress,
  hexToBigInt,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import guardAbiFile from "../../config/abi/TutelaGuard.json";
import type { GuardView } from "./guardView";
import { managersTypedData, withdrawPermitTypedData } from "./permits";

/** An EIP-1193 wallet provider, such as `window.ethereum`. */
export type Eip1193 = { request(args: { method: string; params?: unknown }): Promise<unknown> };

/** Everything a wallet flow needs. `suffix` is the Builder Code suffix from the shared config. */
export type Wallet = {
  provider: Eip1193;
  account: Address;
  view: GuardView;
  suffix: Hex;
  /** Hears of each transaction when the wallet gives its hash, and null when its result is known. The page keeps it, so it outlives the page. */
  onSent?: (sent: SentTx | null) => void;
  /** Hears that the wallet is asked to send now: until it answers, a transaction may go out with no hash known to the page. */
  onAsking?: (step: SentTx["step"]) => void;
  /** Seconds since the epoch on this computer; tests replace it. */
  nowSeconds?: () => number;
};

/** Seconds a signature stays valid. The page asks for a short deadline; the guard sets no maximum. */
const DEADLINE_SECONDS = 30n * 60n;
/** Signatures use nonce key 0 only: the nonce is the count already used on that key. */
const NONCE_KEY = 0n;

/** The guard functions the page calls, from the committed ABI that the deploy writes from the Foundry build. */
const PAGE_GUARD_CALLS: readonly string[] = ["setup", "setRule", "topUp", "revoke"];
export const guardAbi: Abi = (guardAbiFile as Abi).filter((item) => item.type === "function" && PAGE_GUARD_CALLS.includes(item.name));

const spokeAbi = parseAbi([
  "function nonces(address owner, uint192 key) view returns (uint256)",
  "function repay(uint256 reserveId, uint256 amount, address onBehalfOf) returns (uint256, uint256)",
  "function withdraw(uint256 reserveId, uint256 amount, address onBehalfOf) returns (uint256, uint256)",
  "function supply(uint256 reserveId, uint256 amount, address onBehalfOf) returns (uint256, uint256)",
  "function borrow(uint256 reserveId, uint256 amount, address onBehalfOf) returns (uint256, uint256)",
  "function setUsingAsCollateral(uint256 reserveId, bool usingAsCollateral, address onBehalfOf)",
  "function getUserSuppliedAssets(uint256 reserveId, address user) view returns (uint256)",
  "function getUserReserveStatus(uint256 reserveId, address user) view returns (bool usingAsCollateral, bool borrowing)",
]);

const takerAbi = parseAbi(["function nonces(address owner, uint192 key) view returns (uint256)"]);

const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
]);

/** The chain the page expects. Every write passes it, so viem asks the wallet for its chain and refuses on a mismatch. */
function expectedChain(w: Wallet) {
  return defineChain({ id: w.view.chainId, name: "Base", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [] } } });
}

/** Base makes a block every 0.2 s (measured: 432,000 a day), so a receipt is mined within a second and is looked for every second, not every 4 s (viem's default). */
const POLLING_INTERVAL_MS = 1000;
/** After this the page says that the result is not known yet, and keeps looking (viem's default is three minutes). */
const RECEIPT_WAIT_MS = 30_000;

function clients(w: Wallet): { pub: PublicClient; wallet: WalletClient } {
  const transport = custom(w.provider);
  return {
    pub: createPublicClient({ transport, pollingInterval: POLLING_INTERVAL_MS }),
    wallet: createWalletClient({ account: w.account, chain: expectedChain(w), transport, pollingInterval: POLLING_INTERVAL_MS }),
  };
}

/** A write was refused before it reached the wallet. Nothing was sent or signed. */
export class NotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotReadyError";
  }
}

/**
 * Right before a signature or a transaction: ask the wallet for its chain and its account now, and refuse unless
 * the chain is the expected one and the account owns the loan. The screen's own state can be old by the time a
 * flow reaches this point (an awaited read, a signature, a receipt), so it is never trusted here.
 */
async function assertReady(w: Wallet): Promise<void> {
  const chain = Number(hexToBigInt((await w.provider.request({ method: "eth_chainId" })) as Hex));
  if (chain !== w.view.chainId) throw new NotReadyError(SWITCH_TO_BASE);
  const accounts = (await w.provider.request({ method: "eth_accounts" })) as string[];
  if ((accounts[0] ?? "").toLowerCase() !== w.account.toLowerCase()) {
    throw new NotReadyError("Switch to the wallet that owns this loan. Nothing was sent.");
  }
}

/** A wallet that does not know the request: EIP-1193 4200 (unsupported method), JSON-RPC -32601 (method not found) or -32004 (method not supported), at any depth of the cause chain. */
export function isMethodUnsupported(err: unknown): boolean {
  let e: unknown = err;
  for (let depth = 0; depth < 6 && typeof e === "object" && e !== null; depth++) {
    const code = (e as { code?: unknown }).code;
    if (code === 4200 || code === -32601 || code === -32004) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/** User code 4001 (EIP-1193) or "rejected" in the message: the user declined in the wallet. */
export function isRejection(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown }; message?: unknown } | null;
  return e?.code === 4001 || e?.cause?.code === 4001 || (typeof e?.message === "string" && /user (rejected|denied|cancell?ed)|rejected the request|(denied|cancell?ed) by (the )?user|\b0x6985\b/i.test(e.message));
}

/** The reason as one sentence with exactly one full stop at the end. */
export function sentence(reason: string): string {
  return `${reason.replace(/[.\s]+$/, "")}.`;
}

/** The reason as its own sentence after another one: a capital first letter and one full stop. */
export function capitalSentence(reason: string): string {
  const s = sentence(reason);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Said when the wallet is on another chain. */
export const SWITCH_TO_BASE = "Switch your wallet to Base and try again. Nothing was sent.";

/** A short, readable reason for a failed wallet call. Never the full viem trace. */
export function reasonOf(err: unknown): string {
  const e = err as { shortMessage?: unknown; message?: unknown } | null;
  const raw = [e?.shortMessage, e?.message].find((x): x is string => typeof x === "string");
  if (raw === undefined) return "Something went wrong.";
  // A guard error name in the message (a custom error of the contract) never reaches the screen.
  for (const text of [e?.shortMessage, e?.message]) {
    if (typeof text === "string" && plainInside(text) !== text) return plainInside(text);
  }
  return typeof e?.shortMessage === "string" ? e.shortMessage : (raw.split("\n")[0] ?? "unknown error");
}

/**
 * A transaction that the wallet sent, or (no hash) that it may have sent: it answered with an error. `step`: the token approval before a
 * write, or the write itself.
 */
export type SentTx = { step: "approval" | "main" } & ({ hash: Hex } | { hash: null; reason: string });

/** The wallet sent the transaction, or may have sent it, but its receipt could not be read. It may be on the chain, now or later: this is not a failure. */
export class ResultUnknownError extends Error {
  constructor(readonly sent: SentTx) {
    super("We don't know yet if the transaction went through.");
    this.name = "ResultUnknownError";
  }
}

/** "notFound": a working node of the right chain knows no such transaction. "unknown": it is still pending, or nothing could be asked. */
export type SentResult = "success" | "failed" | "notFound" | "unknown";

/** Longer than any good answer of a wallet's node. */
const LOOK_TIMEOUT_MS = 10_000;

/** The result of a sent transaction, read now through the wallet's node. Anything that did not work is "unknown", never "notFound". */
export async function receiptResult(provider: Eip1193 | null, sent: SentTx, chainId: number): Promise<SentResult> {
  if (provider === null || sent.hash === null) return "unknown";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<SentResult>((resolve) => (timer = setTimeout(() => resolve("unknown"), LOOK_TIMEOUT_MS)));
  const result = await Promise.race([lookUp(provider, sent.hash, chainId), tooLong]);
  clearTimeout(timer);
  return result;
}

async function lookUp(provider: Eip1193, hash: Hex, chainId: number): Promise<SentResult> {
  const pub = createPublicClient({ transport: custom(provider) });
  try {
    // A wallet on another chain knows nothing about this transaction.
    if ((await pub.getChainId()) !== chainId) return "unknown";
    const receipt = await pub.getTransactionReceipt({ hash });
    return receipt.status === "success" ? "success" : "failed";
  } catch (err) {
    if (!(err instanceof TransactionReceiptNotFoundError)) return "unknown";
  }
  try {
    await pub.getTransaction({ hash });
    return "unknown";
  } catch (err) {
    return err instanceof TransactionNotFoundError ? "notFound" : "unknown";
  }
}

/** Said when a transaction whose result was not known turns out to have failed. */
export const SENT_FAILED_TEXT = "The transaction failed on Base. Nothing changed.";

export type Failure = { kind: "rejected" | "failed"; text: string } | { kind: "unknown"; text: string; sent: SentTx };

/** The screen text for a failed wallet call. A rejection changed nothing; a sent transaction with no receipt is unknown, not failed; any other failure shows its short reason. */
export function describeFailure(err: unknown): Failure {
  if (err instanceof ResultUnknownError) return { kind: "unknown", text: err.message, sent: err.sent };
  if (err instanceof NotReadyError) return { kind: "failed", text: err.message };
  // viem refused a send because the wallet is on another chain (sendTransaction: assertCurrentChain). The error
  // arrives wrapped (TransactionExecutionError), so walk its causes.
  if (err instanceof BaseError && err.walk((e) => e instanceof ChainMismatchError) !== null) {
    return { kind: "failed", text: SWITCH_TO_BASE };
  }
  if (isRejection(err)) return { kind: "rejected", text: "You cancelled the request. Nothing changed." };
  if (isMethodUnsupported(err)) return { kind: "failed", text: "Your wallet doesn't support this action." };
  return { kind: "failed", text: `The transaction failed. ${capitalSentence(reasonOf(err))}` };
}

// ---- wallet check (story 49) -------------------------------------------------------------------------------

export type WalletCheck = { ok: true; kind: "plain" | "smart" } | { ok: false; reason: string };

const IS_VALID_SIGNATURE = parseAbi(["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)"]);

/**
 * Can this wallet sign the two permissions? A plain wallet signs EIP-712 messages. A wallet that is a contract
 * must answer EIP-1271 `isValidSignature`, because Aave checks its signatures that way. The probe asks with a
 * dummy hash: any 32-byte answer, even a refusal, shows the function exists.
 */
export async function checkWallet(w: Wallet): Promise<WalletCheck> {
  const { pub } = clients(w);
  const code = await pub.getCode({ address: w.account });
  if (code === undefined || code === "0x") return { ok: true, kind: "plain" };
  try {
    await pub.call({
      to: w.account,
      data: encodeFunctionData({ abi: IS_VALID_SIGNATURE, functionName: "isValidSignature", args: [`0x${"11".repeat(32)}`, `0x${"00".repeat(65)}`] }),
    });
    return { ok: true, kind: "smart" };
  } catch {
    return { ok: false, reason: "This smart wallet doesn't support the signatures Aave needs." };
  }
}

// ---- signatures ---------------------------------------------------------------------------------------------

/**
 * The later of the chain's last block time and this computer's clock, plus the window. On Base the two agree. On
 * a local copy of Base the last block is old, but the next block takes the real time, so the chain's time alone
 * would give a deadline that has already passed (Aave then refuses the signature as invalid).
 */
async function deadline(pub: PublicClient, w: Wallet): Promise<bigint> {
  const block = (await pub.getBlock()).timestamp;
  const now = BigInt(Math.floor((w.nowSeconds ?? (() => Date.now() / 1000))()));
  return (block > now ? block : now) + DEADLINE_SECONDS;
}

export type SignedManagers = {
  managers: { onBehalfOf: Address; updates: readonly { positionManager: Address; approve: boolean }[]; nonce: bigint; deadline: bigint };
  signature: Hex;
};

/** Signature 1 of setup: approve the Giver and the Taker as position managers on the spoke. */
export async function signManagers(w: Wallet): Promise<SignedManagers> {
  const { pub, wallet } = clients(w);
  const nonce = await pub.readContract({ address: w.view.spoke, abi: spokeAbi, functionName: "nonces", args: [w.account, NONCE_KEY] });
  const td = managersTypedData({
    chainId: w.view.chainId, spoke: w.view.spoke, user: w.account, giver: w.view.giver, taker: w.view.taker, nonce, deadline: await deadline(pub, w),
  });
  await assertReady(w);
  const signature = await wallet.signTypedData({ account: w.account, ...td });
  return { managers: td.message, signature };
}

export type SignedPermit = {
  permit: { spoke: Address; reserveId: bigint; owner: Address; spender: Address; amount: bigint; nonce: bigint; deadline: bigint };
  signature: Hex;
};

/** A Taker withdraw allowance for the guard: signature 2 of setup, a top-up, or (amount 0) a revoke. */
export async function signPermit(w: Wallet, reserveId: number, amount: bigint): Promise<SignedPermit> {
  const { pub, wallet } = clients(w);
  const nonce = await pub.readContract({ address: w.view.taker, abi: takerAbi, functionName: "nonces", args: [w.account, NONCE_KEY] });
  const td = withdrawPermitTypedData({
    chainId: w.view.chainId, taker: w.view.taker, spoke: w.view.spoke, reserveId: BigInt(reserveId), owner: w.account,
    spender: w.view.guard, amount, nonce, deadline: await deadline(pub, w),
  });
  await assertReady(w);
  const signature = await wallet.signTypedData({ account: w.account, ...td });
  return { permit: td.message, signature };
}

// ---- writes. Every write carries the Builder Code suffix (dataSuffix), and waits for a successful receipt ------

/** Wallet errors that come before a send, so nothing was sent. After any other error the transaction may be on its way. */
const BEFORE_SEND: readonly (abstract new (...args: never[]) => Error)[] = [
  ExecutionRevertedError, FeeCapTooHighError, FeeCapTooLowError, InsufficientFundsError, IntrinsicGasTooHighError, IntrinsicGasTooLowError,
  MethodNotFoundRpcError, MethodNotSupportedRpcError, TipAboveFeeCapError, TransactionTypeNotSupportedError, UnauthorizedProviderError,
  UnsupportedProviderMethodError,
];

function refusedBeforeSend(err: unknown): boolean {
  return isRejection(err) || (err instanceof BaseError && err.walk((e) => BEFORE_SEND.some((kind) => e instanceof kind)) !== null);
}

/**
 * The wallet, and whether it was asked to send. It is asked once: after an error viem may ask again with `wallet_sendTransaction`, and that
 * is let through only when the wallet does not know the first method.
 */
function askedToSend(provider: Eip1193, onAsking: () => void): { provider: Eip1193; asked: () => boolean } {
  let asked = false;
  let unknownMethod = false;
  return {
    asked: () => asked,
    provider: {
      async request(a) {
        if (a.method === "wallet_sendTransaction" && !unknownMethod) throw Object.assign(new Error("not asked again"), { code: -32601 });
        if (a.method === "eth_sendTransaction" || a.method === "wallet_sendTransaction") {
          asked = true;
          onAsking();
        }
        try {
          return await provider.request(a);
        } catch (err) {
          const code = (err as { code?: unknown } | null)?.code;
          if (a.method === "eth_sendTransaction") unknownMethod = code === -32601 || code === -32004;
          throw err;
        }
      },
    },
  };
}

async function send(w: Wallet, to: Address, data: Hex, txStep: SentTx["step"] = "main"): Promise<Hex> {
  const { provider, asked } = askedToSend(w.provider, () => w.onAsking?.(txStep));
  const { pub, wallet } = clients({ ...w, provider });
  await assertReady(w);
  let hash: Hex;
  try {
    hash = await wallet.sendTransaction({ account: w.account, chain: expectedChain(w), to, data, dataSuffix: w.suffix });
  } catch (err) {
    if (!asked() || refusedBeforeSend(err)) throw err;
    throw new ResultUnknownError({ hash: null, reason: reasonOf(err), step: txStep });
  }
  w.onSent?.({ hash, step: txStep });
  let replaced = false;
  let receipt;
  try {
    receipt = await pub.waitForTransactionReceipt({ hash, timeout: RECEIPT_WAIT_MS, onReplaced: (r) => (replaced = r.reason !== "repriced") });
  } catch {
    throw new ResultUnknownError({ hash, step: txStep });
  }
  w.onSent?.(null);
  // viem gives the receipt of the transaction that took this one's place (a cancel in the wallet): that is not this write.
  if (replaced) throw new Error("Another transaction from your wallet replaced this one.");
  if (receipt.status !== "success") throw new Error("The transaction failed on Base.");
  return hash;
}

/** The calldata a write sends, suffix included. Exposed so tests and the page can show what is signed. */
export function withSuffix(data: Hex, suffix: Hex): Hex {
  return concatHex([data, suffix]);
}

export async function sendSetup(w: Wallet, a: { managers: SignedManagers; permit: SignedPermit; trigger: bigint; target: bigint }): Promise<Hex> {
  const data = encodeFunctionData({
    abi: guardAbi, functionName: "setup",
    args: [a.managers.managers, a.managers.signature, a.permit.permit, a.permit.signature, a.trigger, a.target],
  });
  return send(w, w.view.guard, data);
}

export async function sendTopUp(w: Wallet, p: SignedPermit): Promise<Hex> {
  return send(w, w.view.guard, encodeFunctionData({ abi: guardAbi, functionName: "topUp", args: [p.permit, p.signature] }));
}

export async function sendRevoke(w: Wallet, p: SignedPermit): Promise<Hex> {
  return send(w, w.view.guard, encodeFunctionData({ abi: guardAbi, functionName: "revoke", args: [p.permit, p.signature] }));
}

export async function sendSetRule(w: Wallet, trigger: bigint, target: bigint): Promise<Hex> {
  return send(w, w.view.guard, encodeFunctionData({ abi: guardAbi, functionName: "setRule", args: [trigger, target] }));
}

/** Approves `token` to the spoke when the allowance is below `amount`, then runs `call`. Returns the hash of the last write. */
async function withApproval(w: Wallet, token: Address, amount: bigint, call: () => Promise<Hex>): Promise<Hex> {
  const { pub } = clients(w);
  const allowed = await pub.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [w.account, w.view.spoke] });
  if (allowed < amount) {
    await send(w, token, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [w.view.spoke, amount] }), "approval");
  }
  return call();
}

export async function sendRepay(w: Wallet, amount: bigint): Promise<Hex> {
  return withApproval(w, w.view.usdcToken, amount, () =>
    send(w, w.view.spoke, encodeFunctionData({ abi: spokeAbi, functionName: "repay", args: [USDC_RESERVE, amount, w.account] })),
  );
}

export async function sendWithdraw(w: Wallet, reserveId: number, amount: bigint): Promise<Hex> {
  return send(w, w.view.spoke, encodeFunctionData({ abi: spokeAbi, functionName: "withdraw", args: [BigInt(reserveId), amount, w.account] }));
}

export async function sendSupply(w: Wallet, h: { reserveId: number; underlying: Address }, amount: bigint): Promise<Hex> {
  return withApproval(w, h.underlying, amount, () =>
    send(w, w.view.spoke, encodeFunctionData({ abi: spokeAbi, functionName: "supply", args: [BigInt(h.reserveId), amount, w.account] })),
  );
}

/** The stock the account has supplied to the spoke, read now. */
export async function suppliedAssets(w: Wallet, reserveId: number): Promise<bigint> {
  const { pub } = clients(w);
  return pub.readContract({ address: w.view.spoke, abi: spokeAbi, functionName: "getUserSuppliedAssets", args: [BigInt(reserveId), w.account] });
}

/**
 * Deposits a stock: approves it to the spoke when needed, supplies it, and turns it on as collateral when it is not
 * yet (Aave does not do that on a supply: FORK_FACTS). `suppliedBefore` is what the account had supplied before this
 * deposit started. Before each write the state is read again and a step that is already done is skipped, so a retry
 * after a failed or refused step sends only what is missing, and never supplies twice. Each write carries the Builder
 * Code suffix and the chain and owner check. Returns the hash of the last write, or null when nothing was missing.
 */
export async function sendDeposit(w: Wallet, h: { reserveId: number; underlying: Address }, amount: bigint, suppliedBefore: bigint): Promise<Hex | null> {
  let last: Hex | null = null;
  if ((await suppliedAssets(w, h.reserveId)) < suppliedBefore + amount) last = await sendSupply(w, h, amount);
  const { pub } = clients(w);
  const [usingAsCollateral] = await pub.readContract({ address: w.view.spoke, abi: spokeAbi, functionName: "getUserReserveStatus", args: [BigInt(h.reserveId), w.account] });
  if (!usingAsCollateral) {
    last = await send(w, w.view.spoke, encodeFunctionData({ abi: spokeAbi, functionName: "setUsingAsCollateral", args: [BigInt(h.reserveId), true, w.account] }));
  }
  return last;
}

/** Borrows USDC from the spoke for the connected owner. The caller reads the health factor after right before. */
export async function sendBorrow(w: Wallet, amount: bigint): Promise<Hex> {
  return send(w, w.view.spoke, encodeFunctionData({ abi: spokeAbi, functionName: "borrow", args: [USDC_RESERVE, amount, w.account] }));
}

/** The USDC reserve on the Coinbase Stocks spoke (spec 4.1). */
export const USDC_RESERVE = 7n;

export async function tokenBalance(w: Wallet, token: Address): Promise<bigint> {
  const { pub } = clients(w);
  return pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [w.account] });
}

export async function usdcBalance(w: Wallet): Promise<bigint> {
  return tokenBalance(w, w.view.usdcToken);
}

// ---- connection ---------------------------------------------------------------------------------------------

export type Connection = { account: Address; chainId: number };

/** Asks the wallet for an account (this opens the wallet's own prompt) and reads its chain. */
export async function connect(provider: Eip1193): Promise<Connection> {
  const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
  const first = accounts[0];
  if (!first) throw new Error("The wallet gave no account.");
  const chainId = Number(hexToBigInt((await provider.request({ method: "eth_chainId" })) as Hex));
  return { account: getAddress(first), chainId };
}

export async function switchChain(provider: Eip1193, chainId: number): Promise<void> {
  await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: `0x${chainId.toString(16)}` }] });
}
