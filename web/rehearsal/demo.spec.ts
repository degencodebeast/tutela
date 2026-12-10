import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect } from "@playwright/test";
import { test } from "../e2e/capture";
import { installWallet } from "../e2e/wallet";
import { readFileSync } from "node:fs";
import { amountText } from "../lib/receiptView";
import { figure } from "../lib/demoFigures";
import {
  LOGS, CONSENT, chain, keeperOnce, minedHash, receiptsOf, hfNumber, endsWithBuilderCode, expectForkTag,
  openLoan, connectWallet, runSetup, pageWrites, type Snap, type Liquidation,
} from "./helpers";

// Ticket 24: the demo staged from one command (scripts/demo-stage.sh), beats 1 to 6, on the same contract and app a user sees.
// Beats 3 and 4 are one loan and one fall: a snapshot taken before the guard is set up, so beat 4 replays the same loan and the
// same two falls with no guard and ends in a real liquidation call. Every screen carries the fork tag, checked on each one.
// The narration lines (what the presenter reads aloud) go to logs/demo-narration.txt, and scripts/demo-stage.sh prints them.

const ACCOUNT_MAIN = (process.env.REHEARSAL_ACCOUNT_MAIN ?? "") as `0x${string}`;
const ACCOUNT_SECOND = (process.env.REHEARSAL_ACCOUNT_SECOND ?? "") as `0x${string}`;
const ACCOUNT_BORROW = (process.env.REHEARSAL_ACCOUNT_BORROW ?? "") as `0x${string}`;
const NARRATION = path.join(LOGS, "demo-narration.txt");
const FALL_BPS = "1500"; // each of the two legs of the fall, in basis points
const RUN_RECORD = path.join(LOGS, "demo-run.json");

// Every spoken figure is written the way the page writes it (web/lib/demoFigures.ts): a health factor cut to two decimals, an amount in
// the receipt's own format. The raw value of each one is kept in the run record, so the narration test derives the same text from it.
const hf = (wad: string) => figure("hf", wad);
const usdc = (v: string) => figure("usdc", v);
const nvdac = (v: string) => figure("nvdac", v);
const raw: Record<string, string> = {};
const values: Record<string, string> = {};

const say = (line: string) => {
  appendFileSync(NARRATION, `${line}\n`);
  console.log(`narration: ${line}`);
};

let fresh: string[] = [];
let snapshotBeforeSetup = "";
let snapshotClean = "";
let beat3HealthAfterFirstLeg = "";

test.describe.configure({ mode: "serial" });

test("beat 1: the health page opens on the liquidation price; the weekend margin line follows", async ({ page }) => {
  for (const [name, v] of Object.entries({ ACCOUNT_MAIN, ACCOUNT_SECOND, ACCOUNT_BORROW })) expect(v, `${name} is set by scripts/rehearsal.sh`).not.toBe("");
  writeFileSync(NARRATION, "");
  chain("init", "-clear-code", [ACCOUNT_MAIN, ACCOUNT_SECOND, ACCOUNT_BORROW].join(","));
  // Warm the fork once (the first protect on a cold fork is slow): a throwaway armed loan, protected by a stranger.
  const warm = `0x${[...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  chain("stage", "-borrower", warm, "-hf", "1.105", "-arm");
  chain("stranger", "-borrower", warm);
  chain("rule-off", "-borrower", warm);
  chain("stage", "-borrower", ACCOUNT_MAIN, "-hf", "1.30");
  snapshotBeforeSetup = chain<{ snapshot: string }>("snapshot").snapshot;
  await page.goto(`/health/${ACCOUNT_MAIN}`);
  await expectForkTag(page);
  await expect.poll(async () => Number(await page.getByTestId("health-factor").textContent()), { message: "health factor near 1.30" }).toBeGreaterThan(1.28);
  const liquidation = page.getByText("Liquidation price").first();
  await expect(liquidation).toBeVisible();
  say("Step 1: this is the health page for a real-looking loan. It shows the liquidation price. Tutela acts while you are not watching, on any market day.");
  say("All 47 Base liquidations from 2026-09-25 to 2026-11-20 fell on weekdays. None fell on a Saturday or a Sunday.");
  // The second half of step 1: the weekend margin line.
  await expect(page.getByTestId("weekend-panel")).toBeVisible();
  say("Step 1, second half: the weekend line shows the margin if stock prices pause over the weekend. It is an estimate from stock futures, not a stock trade.");
  await page.screenshot({ path: path.join(LOGS, "demo-1-health.png"), fullPage: true });
});

test("beat 2: guard setup on the fork (two signatures, one transaction)", async ({ page }) => {
  await openLoan(page, ACCOUNT_MAIN);
  await expectForkTag(page);
  await expect(page.getByTestId("guard-word")).toHaveText("Guard off", { timeout: 30_000 });
  await connectWallet(page, ACCOUNT_MAIN);
  await runSetup(page);
  await expect(page.getByTestId("guard-word")).toHaveText("Guard on", { timeout: 20_000 });
  fresh = await pageWrites(page);
  for (const h of fresh) await endsWithBuilderCode(h);
  await page.screenshot({ path: path.join(LOGS, "demo-2-setup.png"), fullPage: true });
  say("Step 2: the guard is on. Two signatures and one transaction. This is a replay on a copy of Base.");
});

test("beat 3: the fall, the time jump, the protect and the receipt", async ({ page }) => {
  const l1 = ACCOUNT_MAIN;
  const before = chain<Snap>("snap", "-borrower", l1);
  chain("fall", "-bps", FALL_BPS, "-borrower", l1);
  const fell = chain<Snap>("warp", "-seconds", "150", "-borrower", l1);
  expect(hfNumber(fell.healthFactor!), "the first leg of the fall puts the loan under its trigger").toBeLessThan(1.15);
  expect(hfNumber(fell.healthFactor!), "and the loan is still above liquidation").toBeGreaterThan(1.0);
  const k = keeperOnce("demo-protect");
  expect(k.status, "keeper -once exits 0").toBe(0);
  const hash = minedHash(k.text, l1);
  expect(hash, "the keeper protected the page-created rule").not.toBeNull();
  const [r] = receiptsOf(l1);
  expect(r!.txHash.toLowerCase()).toBe(hash!.toLowerCase());
  await endsWithBuilderCode(hash!);
  const f = r!.fields;
  await page.goto(`/loan/${l1}`);
  await expectForkTag(page);
  const receipt = page.getByTestId("receipt").first();
  await expect(receipt).toContainText("Receipt: protect run by", { timeout: 60_000 });
  expect(/0x[0-9a-fA-F]{64}/.exec((await receipt.textContent()) ?? "")?.[0].toLowerCase()).toBe(hash!.toLowerCase());
  await page.screenshot({ path: path.join(LOGS, "demo-3-receipt.png"), fullPage: true });
  beat3HealthAfterFirstLeg = f.healthFactorAfter!;
  // The second leg of the fall: the protected loan survives it.
  chain("fall", "-bps", FALL_BPS, "-borrower", l1);
  const second = chain<Snap>("warp", "-seconds", "150", "-borrower", l1);
  expect(hfNumber(second.healthFactor!), "with the guard, the loan survives both legs").toBeGreaterThan(1.0);
  raw.guardHfAfterSecondFall = second.healthFactor!;
  raw.beat3HfBeforeFall = before.healthFactor!;
  raw.beat3HfAfterFall = fell.healthFactor!;
  raw.beat3ReceiptHfBefore = f.healthFactorBefore!;
  raw.beat3ReceiptHfAfter = f.healthFactorAfter!;
  raw.beat3RepayUsdc = f.repay!;
  raw.beat3StockSoldNvdac = f.stockSold!;
  raw.beat3TipUsdc = f.tip!;
  values.beat3ProtectTx = hash!;
  say(`Step 3: stock fell ${Number(FALL_BPS) / 100}%. Health factor ${hf(before.healthFactor!)} then ${hf(fell.healthFactor!)} under the 1.15 trigger.`);
  say(`Step 3: the guard protected. Repaid ${usdc(f.repay!)} USDC. Sold ${nvdac(f.stockSold!)} NVDAc. Tip ${usdc(f.tip!)} USDC.`);
  say(`Step 3: health factor before ${hf(f.healthFactorBefore!)}, after ${hf(f.healthFactorAfter!)}. Transaction ${hash}.`);
  say(`Step 3: stock fell ${Number(FALL_BPS) / 100}% again. With the guard the health factor is ${hf(second.healthFactor!)}: not liquidated.`);
});

test("beat 4: the same loan, the same fall, no guard: a real liquidation", async ({ page }) => {
  const l1 = ACCOUNT_MAIN;
  chain("revert", "-id", snapshotBeforeSetup);
  // The same state again, kept for the extra scene: a revert takes the pool and the oracle back to where they were before any fall.
  snapshotClean = chain<{ snapshot: string }>("snapshot").snapshot;
  const before = chain<Snap>("snap", "-borrower", l1);
  chain("fall", "-bps", FALL_BPS, "-borrower", l1);
  const firstLeg = chain<Snap>("warp", "-seconds", "150", "-borrower", l1);
  expect(hfNumber(firstLeg.healthFactor!), "the first leg is the same fall as beat 3").toBeLessThan(1.15);
  expect(Math.abs(hfNumber(firstLeg.healthFactor!) - hfNumber(before.healthFactor!) * 0.85), "and moves the loan the same way").toBeLessThan(0.02);
  expect(receiptsOf(l1), "no guard, no protect").toHaveLength(0);
  chain("fall", "-bps", FALL_BPS, "-borrower", l1);
  const second = chain<Snap>("warp", "-seconds", "150", "-borrower", l1);
  expect(hfNumber(second.healthFactor!), "without the guard the second leg takes the loan under 1.00").toBeLessThan(1.0);
  const lq = chain<Liquidation>("liquidate", "-borrower", l1);
  expect(lq.debtClosed, "the liquidation closed the debt").toBe(true);
  const account = chain<{ borrowCount: string; totalDebtValueRay: string }>("account", "-borrower", l1);
  expect(account.borrowCount).toBe("0");
  expect(BigInt(account.totalDebtValueRay)).toBe(0n);
  await page.goto(`/loan/${l1}`);
  await expectForkTag(page);
  // The page says the loan was liquidated, with the values of the spoke's own log (read from the transaction, not from the page's path).
  const panel = page.getByTestId("liquidated");
  await expect(panel).toBeVisible({ timeout: 60_000 });
  await expect(panel.getByRole("heading", { name: "Liquidated", exact: true })).toBeVisible();
  await expect(panel.getByTestId("liquidated-tx")).toHaveText(lq.txHash);
  // The page adds the restored premium (ray, rounded up to a USDC unit) to the debt repaid.
  const ray = 10n ** 27n;
  const repaidWithPremium = BigInt(lq.debtRepaid) + (BigInt(lq.premiumRestoredRay) + ray - 1n) / ray;
  await expect(panel.getByTestId("liquidated-debt")).toHaveText(`${amountText(repaidWithPremium, 6, 6)} USDC`);
  await expect(panel.getByTestId("liquidated-stock")).toHaveText(`${amountText(BigInt(lq.stockSeized), 8, 6)} NVDAc`);
  // The fork label is on the page once (the health card carries it); the panel does not repeat it.
  await expect(page.getByText("Replay on a copy of Base")).toHaveCount(1);
  // The health card says Liquidation found in place of the Healthy badge (the page cannot tell that this liquidation is why there is no debt now).
  await expect(page.getByTestId("guard-plate")).toHaveText("Liquidation found");
  await expect(page.getByText("Healthy", { exact: true })).toHaveCount(0);
  // The panel is above the health card and inside the first 800 px of a 1280 x 800 window.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.reload();
  const card = await page.getByRole("region", { name: "Health and guard" }).boundingBox();
  const box = await panel.boundingBox();
  expect(card && box && box.y + box.height <= card.y, "the Liquidated panel is above the health card").toBe(true);
  expect(box && box.y + box.height <= 800, "the Liquidated panel is inside the first 800 px").toBe(true);
  await expect(page.getByTestId("no-debt")).toContainText("A liquidation took part of your stock");
  // Cross-check against the chain, apart from the log words: the stock seized at the oracle price equals the collateral that left, and the
  // debt repaid equals the debt before (each within two cents).
  const seizedUsd = (Number(BigInt(lq.stockSeized)) / 1e8) * (Number(BigInt(second.oraclePrice)) / 1e8);
  expect(Math.abs(seizedUsd - (Number(lq.collateralUsdBefore) - Number(lq.collateralUsdAfter))), "stock seized x oracle price = collateral drop").toBeLessThan(0.02);
  // The debt value is in dollars at the oracle's USDC price (a hair under 1.00), the repaid debt is in USDC units: they agree within 0.1%.
  const repaidUsdc = Number(BigInt(lq.debtRepaid)) / 1e6;
  expect(Math.abs(repaidUsdc - Number(lq.debtUsdBefore)) / repaidUsdc, "debt repaid = debt before").toBeLessThan(0.001);
  await page.screenshot({ path: path.join(LOGS, "demo-4-liquidated.png"), fullPage: true });
  raw.noGuardHfAfterSecondFall = second.healthFactor!;
  raw.debtRepaidUsdc = lq.debtRepaid;
  raw.stockTakenNvdac = lq.stockSeized;
  values.debtUsdBeforeAfter = `${lq.debtUsdBefore} to ${lq.debtUsdAfter}`;
  values.collateralUsdBeforeAfter = `${lq.collateralUsdBefore} to ${lq.collateralUsdAfter}`;
  values.liquidationTx = lq.txHash;
  say(`Step 4: the same loan, the same two falls, no guard. Health factor ${hf(second.healthFactor!)}, under 1.00.`);
  say(`Step 4: the page says Liquidation found: debt repaid ${amountText(repaidWithPremium, 6, 6)} USDC, stock taken ${amountText(BigInt(lq.stockSeized), 8, 6)} NVDAc.`);
  say(`Step 4: a liquidator called Aave. Debt ${lq.debtUsdBefore} USD became ${lq.debtUsdAfter}. Collateral ${lq.collateralUsdBefore} USD became ${lq.collateralUsdAfter}. Transaction ${lq.txHash}.`);
  say(`Step 4: the protected loan in step 3 was at ${hf(beat3HealthAfterFirstLeg)} after the guard acted.`);
});

test("beat 5: the borrow screen with the 1.4 page limit and the cost box", async ({ page }) => {
  const account = ACCOUNT_BORROW;
  execFileSync(path.join(process.env.REHEARSAL_BIN ?? "", "stage"), ["-borrower", account, "-wallet-stock", "1000000000"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: process.env });
  await installWallet(page, account);
  await page.goto(`/borrow/${account}`);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
  await expectForkTag(page);
  await page.getByLabel(CONSENT).check();
  await page.locator("#deposit-amount").fill("0.1");
  await page.locator("#borrow-amount").fill("1.00");
  await expect(page.getByTestId("health-after-value")).toHaveText(/^\d+\.\d\d$/, { timeout: 30_000 });
  await expect(page.getByTestId("cost-box")).toBeVisible();
  await page.locator("#borrow-amount").fill("9.00");
  await expect(page.getByTestId("borrow-blocked")).toContainText("This would take your health factor under 1.4. Borrow less or add stock.", { timeout: 30_000 });
  await page.screenshot({ path: path.join(LOGS, "demo-5-borrow.png"), fullPage: true });
  say("Step 5: the borrow screen stops at a health factor of 1.4 and shows the cost box. A borrow past the limit is refused with the reason.");
});

test("beat 6: a stranger calls protect and earns the tip; revoke", async ({ page }) => {
  const l2 = ACCOUNT_SECOND;
  chain("stage", "-borrower", l2, "-hf", "1.105");
  await openLoan(page, l2);
  await expectForkTag(page);
  await connectWallet(page, l2);
  await runSetup(page);
  const r = chain<{ txHash: string; stranger: string; receipt: Record<string, string>; strangerUsdcBefore: string; strangerUsdcAfter: string }>("stranger", "-borrower", l2);
  const tip = BigInt(r.receipt.tip!);
  expect(tip > 0n, "a stranger's protect pays the tip").toBe(true);
  expect(BigInt(r.strangerUsdcAfter) - BigInt(r.strangerUsdcBefore), "the stranger's USDC grew by exactly the tip").toBe(tip);
  await page.goto(`/loan/${l2}`);
  await expectForkTag(page);
  await expect(page.getByTestId("receipt").first()).toContainText(r.txHash, { timeout: 60_000 });
  await page.screenshot({ path: path.join(LOGS, "demo-6-stranger.png"), fullPage: true });
  await connectWallet(page, l2);
  await page.getByRole("button", { name: "Turn guard off" }).click();
  await page.getByRole("button", { name: "Turn guard off" }).last().click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is off.", { timeout: 30_000 });
  await expect(page.getByTestId("guard-word")).toHaveText("Guard off", { timeout: 30_000 });
  chain("warp", "-seconds", "1000", "-borrower", l2);
  expect(chain<{ revertReason: string }>("simulate", "-borrower", l2).revertReason, "after revoke the guard refuses").toContain("RuleOff");
  await page.screenshot({ path: path.join(LOGS, "demo-6-revoked.png"), fullPage: true });
  raw.strangerTipUsdc = String(tip);
  values.strangerProtectTx = r.txHash;
  say(`Step 6: a stranger with no rights called protect and earned a tip of ${usdc(String(tip))} USDC. Transaction ${r.txHash}.`);
  say("Step 6: the owner turned the guard off. A further protect is refused: the rule is off.");
});

// Beat 9, an extra scene after the eight main beats: the guarded stock's reserve is frozen through the spoke's real config setter
// (the freeze command), the price falls past the trigger, the keeper protects, the debt is repaid and the unsold stock goes to the
// borrower's wallet. The caption below is added to the screen by this test only: it is not page text, and the page never says "frozen".
const FROZEN_CAPTION = "Aave refused the stock back (frozen market). Tutela still repaid the debt and sent the rest to your wallet.";
async function stagingCaption(page: import("@playwright/test").Page, lines: string[]) {
  await page.evaluate((texts) => {
    document.querySelector('[data-testid="staging-caption"]')?.remove();
    const box = document.createElement("div");
    box.setAttribute("data-testid", "staging-caption");
    box.style.cssText = "display:block;padding:12px 16px;background:#0A0B0D;color:#FFFFFF;font:16px/1.4 system-ui,sans-serif;text-align:center";
    for (const t of texts) {
      const p = document.createElement("p");
      p.style.margin = "0";
      p.textContent = t;
      box.appendChild(p);
    }
    document.body.prepend(box);
  }, lines);
}

test("beat 9 (extra): a frozen stock market: the debt is repaid and the rest goes to the borrower's wallet", async ({ page }) => {
  chain("revert", "-id", snapshotClean);
  const addr = `0x${[...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  chain("stage", "-borrower", addr, "-hf", "1.30", "-arm");
  // The freeze command reads the reserve config back after the setter call and fails unless the reserve is frozen and not paused.
  expect(chain<{ frozen: boolean }>("freeze").frozen, "the reserve config reads back frozen before the price falls").toBe(true);
  chain("fall", "-bps", FALL_BPS, "-borrower", addr);
  const fell = chain<Snap>("warp", "-seconds", "150", "-borrower", addr);
  expect(hfNumber(fell.healthFactor!), "the fall puts the loan under its trigger").toBeLessThan(1.15);
  expect(hfNumber(fell.healthFactor!), "and above liquidation").toBeGreaterThan(1.0);
  await page.goto(`/loan/${addr}`);
  await expectForkTag(page);
  // Before the protect, the page already says the rest will go to the wallet.
  const rest = page.getByTestId("rest-to-wallet");
  await expect(rest).toBeVisible({ timeout: 60_000 });
  await stagingCaption(page, ["Replay on a copy of Base", FROZEN_CAPTION]);
  await page.screenshot({ path: path.join(LOGS, "demo-9-frozen-before.png"), fullPage: true });
  const k = keeperOnce("demo-frozen");
  expect(k.status, "keeper -once exits 0").toBe(0);
  const hash = minedHash(k.text, addr);
  expect(hash, "the keeper protected the loan with the frozen stock").not.toBeNull();
  const [r] = receiptsOf(addr);
  expect(r!.txHash.toLowerCase()).toBe(hash!.toLowerCase());
  const f = r!.fields;
  expect(BigInt(f.stockResupplied!), "nothing was resupplied: Aave refused it").toBe(0n);
  const sent = BigInt(f.stockWithdrawn!) - BigInt(f.stockSold!);
  expect(sent > 0n, "the unsold stock went to the wallet").toBe(true);
  await page.reload();
  await expectForkTag(page);
  const receipt = page.getByTestId("receipt").first();
  await expect(receipt).toContainText("Receipt: protect run by", { timeout: 60_000 });
  await expect(receipt).toContainText("Unsold stock sent to the borrower's wallet");
  await stagingCaption(page, ["Replay on a copy of Base", FROZEN_CAPTION]);
  await expect(page.getByTestId("staging-caption")).toContainText(FROZEN_CAPTION);
  await page.screenshot({ path: path.join(LOGS, "demo-9-frozen.png"), fullPage: true });
  raw.frozenHfBefore = f.healthFactorBefore!;
  raw.frozenHfAfter = f.healthFactorAfter!;
  raw.frozenRepayUsdc = f.repay!;
  raw.frozenStockSentNvdac = String(sent);
  values.frozenTx = hash!;
  say(`Step 9: stock fell ${Number(FALL_BPS) / 100}%. Health factor ${hf(fell.healthFactor!)}, under the 1.15 trigger. The stock market on Aave was frozen.`);
  say(`Step 9: the guard protected. Health factor before ${hf(f.healthFactorBefore!)}, after ${hf(f.healthFactorAfter!)}. Repaid ${usdc(f.repay!)} USDC. Sent ${nvdac(String(sent))} NVDAc to the borrower's wallet. Transaction ${hash}.`);
  // The run record: one entry for docs/demo/runs.json, with the raw value of every figure and the transaction hashes, under one run id.
  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  const runId = process.env.DEMO_RUN_ID ?? `stage-${date}-${now.toISOString().slice(11, 16).replace(":", "")}`;
  const cfg = JSON.parse(readFileSync(path.join(LOGS, "..", "config", "tutela.json"), "utf8"));
  const entry = { kind: "run", command: "scripts/demo-stage.sh", block: cfg.fork.blockNumber, date, ...(process.env.REHEARSAL_UNPINNED ? { unpinned: true } : {}), values, raw };
  writeFileSync(RUN_RECORD, `${JSON.stringify({ runId, entry }, null, 2)}\n`);
  console.log(`narration: run id ${runId}`);
});
