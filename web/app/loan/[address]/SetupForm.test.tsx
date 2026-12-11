import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { find } from "../../hookHarness";
import type { EstimateState } from "@/lib/estimateText";
import { RuleFields, SetupForm } from "./SetupForm";
import { payLines } from "@/lib/setupCopy";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

const PAY = payLines({ bandCeilingBps: 250, feeBps: 10, tipMaxBps: 200 });
const stocks = [{ reserveId: 5, symbol: "NVDAc", decimals: 8, supplied: 1_000_000_000n, underlying: "0xb20000000000000000000078ee7ce2fE4908108C" as const }];

type Over = { consent?: boolean; allowance?: string; canStart?: boolean; startReason?: string | null };
function form(estimate: EstimateState, over: Over = {}): Promise<string> {
  return html(
    <SetupForm
      stocks={stocks}
      bounds={{ minTrigger: 113, maxTrigger: 136, minTargetGap: 6, maxTarget: 161 }}
      draft={{ reserveId: 5, trigger: 118, target: 133, allowance: over.allowance ?? "7.5", consent: over.consent ?? false }}
      healthFactor="1.40"
      canStart={over.canStart ?? true}
      startReason={over.startReason ?? null}
      notice={null}
      payLines={PAY}
      estimate={estimate}
      onDraft={() => {}}
      onStart={() => {}}
    />,
  );
}

describe("SetupForm card", () => {
  it("says what the guard can do, how much it may sell, what it costs and the wallet steps, under plain headings with no tags", async () => {
    const out = await form({ kind: "ok", symbol: "NVDAc", priceAtTrigger: "150.00", repayUsdc: "439.64", stockSold: "2.99540000", healthFactorAfter: "1.31" });
    expect(out).toContain("<h3>What the guard can do</h3>");
    expect(out).toContain(
      'data-testid="rule-statement">If your health factor falls below 1.18, the guard can sell some of your NVDAc and repay your loan. It can use up to 7.5 NVDAc.</p>',
    );
    expect(out).toContain("It tries to bring your health factor back to about 1.33.");
    expect(out).toContain("<h3>How much it may sell</h3>");
    expect(out).toContain('data-testid="setup-estimate">About 2.9954 NVDAc, at today&#x27;s prices. The real amount may differ.</p>');
    expect(out).toContain("<h3>What you pay when it acts</h3>");
    expect(out).toMatch(/data-testid="limits-text"><li>Tutela&#x27;s fee: up to 0\.1% of the amount repaid<\/li><li>Tip to whoever runs the rescue: up to 2% of the amount repaid<\/li><li>The stock may sell for up to 2\.5% below the market price<\/li><\/ul>/);
    expect(out).toContain("<h3>Your wallet will ask you three times</h3>");
    expect(out).toMatch(/<ol class="t-steplist" data-testid="setup-steps"><li>Let Aave&#x27;s helper contracts act on your loan \(no network fee\)<\/li><li>Let the guard use up to 7\.5 NVDAc \(no network fee\)<\/li><li>Turn on the guard \(small network fee\)<\/li><\/ol>/);
    for (const gone of [">limit<", ">estimate<", "t-chips", "Two signatures and one transaction"]) expect(out, gone).not.toContain(gone);
  });
  it("says a small loan is repaid in full", async () => {
    const out = await html(
      <SetupForm stocks={stocks} bounds={{ minTrigger: 113, maxTrigger: 136, minTargetGap: 6, maxTarget: 161 }} draft={{ reserveId: 5, trigger: 118, target: 133, allowance: "7.5", consent: false }}
        healthFactor="1.40" canStart startReason={null} notice={null} payLines={PAY} estimate={{ kind: "error" }} onDraft={() => {}} onStart={() => {}} repaysWholeLoan />,
    );
    expect(out).toContain('data-testid="setup-aim">This loan is small, so the guard repays all of it.</p>');
    expect(out).toContain("We can&#x27;t estimate this right now. The limit above still applies.");
  });
  it("names the limit the guard limit, with plain help", async () => {
    const out = await form({ kind: "reading" });
    expect(out).toContain("Guard limit");
    expect(out).not.toContain("Allowance");
  });
  it("says why there is no estimate", async () => {
    const out = await form({ kind: "none", reason: "this address has no loan" });
    expect(out).toContain("No estimate: this address has no loan.");
  });
});

describe("the estimate while the values change", () => {
  it("says Updating the estimate, never an old figure", async () => {
    const out = await form({ kind: "reading" });
    expect(out).toMatch(/data-testid="setup-estimate">Updating the estimate\.</);
    expect(out).not.toContain("Loading the estimate");
  });
  it("each slider says when it is held and when it is let go, so the estimate waits for the end of a drag", () => {
    const onHold = vi.fn();
    const tree = RuleFields({ trigger: 118, target: 133, healthFactor: "1.40", bounds: { minTrigger: 113, maxTrigger: 136, minTargetGap: 6, maxTarget: 161 }, disabled: false, onChange: () => {}, onHold });
    for (const id of ["trigger", "target"]) {
      const input = find(tree, (p) => p.id === id).props as Record<string, () => void>;
      input.onPointerDown?.();
      expect(onHold).toHaveBeenLastCalledWith(true);
      for (const end of ["onPointerUp", "onPointerCancel", "onBlur"]) {
        onHold.mockClear();
        input[end]?.();
        expect(onHold, `${id} ${end}`).toHaveBeenLastCalledWith(false);
      }
    }
  });
});

describe("the start button", () => {
  const ok: EstimateState = { kind: "reading" };
  const startButton = (out: string) => out.match(/<button[^>]*class="t-cta-btn"[^>]*>([^<]*)<\/button>/);
  it("reads Turn on the guard and sits directly after the fields and the consent box, before the limit and the estimate", async () => {
    const out = await form(ok);
    expect(startButton(out)?.[1]).toBe("Turn on the guard");
    const at = (needle: string) => {
      const i = out.indexOf(needle);
      expect(i, needle).toBeGreaterThan(-1);
      return i;
    };
    const limitHelp = at("You can raise it later.");
    const consent = at('class="consent"');
    const button = at('class="t-cta-btn"');
    expect(limitHelp).toBeLessThan(consent);
    expect(consent).toBeLessThan(button);
    expect(button).toBeLessThan(at('data-testid="rule-statement"'));
    expect(button).toBeLessThan(at('data-testid="setup-estimate"'));
    expect(button).toBeLessThan(at('data-testid="limits-text"'));
  });
  it("shows the reason it is off beside it, tied to it for a screen reader", async () => {
    const cases: [Over, string][] = [
      [{ canStart: false, startReason: "Connect wallet to start." }, "Connect wallet to start."],
      [{ canStart: false, startReason: "No debt: the guard has nothing to protect." }, "No debt: the guard has nothing to protect."],
      [{ allowance: "" , consent: true }, "Enter a guard limit above 0."],
      [{ consent: false }, "Tick the box above to continue."],
    ];
    for (const [over, reason] of cases) {
      const out = await form(ok, over);
      const b = startButton(out)?.[0] ?? "";
      expect(b, reason).toContain("disabled");
      expect(b, reason).toContain('aria-describedby="setup-start-reason"');
      expect(out, reason).toMatch(new RegExp(`id="setup-start-reason"[^>]*>${reason.replace(/[.:]/g, "\\$&")}<`));
    }
  });
  it("shows no reason when it is on", async () => {
    const out = await form(ok, { consent: true });
    expect(startButton(out)?.[0]).not.toContain("disabled");
    expect(out).not.toContain("setup-start-reason");
  });
});

describe("plain words for the three settings", () => {
  const bounds = { minTrigger: 113, maxTrigger: 136, minTargetGap: 6, maxTarget: 161 };
  type F = { trigger?: number; target?: number; healthFactor?: string | null; fallStock?: string | null; repaysWholeLoan?: boolean };
  const fields = (f: F = {}) =>
    html(
      <RuleFields
        trigger={f.trigger ?? 118}
        target={f.target ?? 133}
        healthFactor={f.healthFactor === undefined ? "1.40" : f.healthFactor}
        bounds={bounds}
        disabled={false}
        fallStock={f.fallStock ?? null}
        repaysWholeLoan={f.repaysWholeLoan}
        onChange={() => {}}
      />,
    );
  it("asks when Tutela should step in, under the small label Trigger", async () => {
    const out = await fields();
    expect(out).toMatch(/<label[^>]*for="trigger"[^>]*>.*Trigger.*When should Tutela step in\?.*<\/label>/);
    expect(out).toContain("Tutela can step in when your health factor falls below 1.18.");
    expect(out).not.toContain("will");
  });
  it("adds the stock fall from now when the guarded stock is the only collateral, rounded down", async () => {
    expect(await fields({ fallStock: "NVDAc" })).toContain("Tutela can step in when your health factor falls below 1.18. That is about a 15% fall in NVDAc from now.");
    expect(await fields({ fallStock: "NVDAc", trigger: 115, healthFactor: "1.30" })).toContain("That is about an 11% fall in NVDAc from now.");
    expect(await fields({ fallStock: "NVDAc", trigger: 125, healthFactor: "1.50" })).toContain("That is about a 16% fall in NVDAc from now.");
  });
  it("says no fall when another collateral is there or the health factor is not known", async () => {
    expect(await fields()).not.toContain("% fall");
    expect(await fields({ fallStock: "NVDAc", healthFactor: null })).not.toContain("% fall");
  });
  it("says Tutela can step in right away when the loan is already below the trigger, with no fall", async () => {
    const out = await fields({ fallStock: "NVDAc", trigger: 125, healthFactor: "1.20" });
    expect(out).toContain("Your loan is already below this, so Tutela can step in right away.");
    expect(out).not.toContain("% fall");
  });
  it("asks how far to bring the loan back, under the small label Target", async () => {
    const out = await fields();
    expect(out).toMatch(/<label[^>]*for="target"[^>]*>.*Target.*How far should it bring your loan back\?.*<\/label>/);
    expect(out).toContain("Tutela repays enough to bring your health factor back to about 1.33.");
    expect(out).not.toContain("This loan is small");
    expect(await fields({ repaysWholeLoan: true })).toContain("This loan is small, so Tutela repays all of it.");
  });
  it("asks how much stock it may sell, under the small label Guard limit", async () => {
    const out = await form({ kind: "reading" });
    expect(out).toMatch(/<label[^>]*for="allowance"[^>]*>.*Guard limit.*How much stock may it sell\?.*<\/label>/);
    expect(out).toContain("Tutela can never take more than this. You can raise it later.");
    expect(out).not.toContain("The most stock the guard may withdraw in total.");
  });
});

describe("the form passes the loan facts to the fields", () => {
  const setup = (extra: { stockIsOnlyCollateral?: boolean; repaysWholeLoan?: boolean }) =>
    html(
      <SetupForm
        stocks={stocks}
        bounds={{ minTrigger: 113, maxTrigger: 136, minTargetGap: 6, maxTarget: 161 }}
        draft={{ reserveId: 5, trigger: 118, target: 133, allowance: "7.5", consent: false }}
        healthFactor="1.40"
        canStart
        startReason={null}
        notice={null}
      payLines={PAY}
        estimate={{ kind: "reading" }}
        onDraft={() => {}}
        onStart={() => {}}
        {...extra}
      />,
    );
  it("tells the fall in the chosen stock only when the page knows it is the only collateral", async () => {
    expect(await setup({})).not.toContain("% fall");
    expect(await setup({ stockIsOnlyCollateral: true })).toContain("That is about a 15% fall in NVDAc from now.");
  });
  it("says a small loan is repaid in full only when told", async () => {
    expect(await setup({})).not.toContain("This loan is small");
    expect(await setup({ repaysWholeLoan: true })).toContain("This loan is small, so Tutela repays all of it.");
  });
});

describe("risk notes on the form", () => {
  const bounds = { minTrigger: 113, maxTrigger: 136, minTargetGap: 6, maxTarget: 161 };
  const fields = (trigger = 118, target = 133, healthFactor: string | null = "1.30") =>
    html(<RuleFields trigger={trigger} target={target} healthFactor={healthFactor} bounds={bounds} disabled={false} onChange={() => {}} />);
  const input = (out: string, id: string) => out.match(new RegExp(`<input id="${id}"[^>]*>`))?.[0] ?? "";
  it("names both ends of each slider beside its number", async () => {
    const out = await fields();
    expect(out).toContain("1.13</b> Steps in later. More risk of liquidation.");
    expect(out).toContain("1.36</b> Steps in sooner. May sell after a small fall.");
    expect(out).toContain("1.24</b> Sells less. Leaves less room if the price keeps falling.");
    expect(out).toContain("1.61</b> Sells more. Leaves more room if the price keeps falling.");
  });
  it("gives the trigger note, which follows the trigger", async () => {
    expect(await fields(118)).toMatch(/data-testid="trigger-note"[^>]*>1\.18 is 0\.18 above liquidation at 1\.00 and 0\.12 below your health factor now, 1\.30\.</);
    expect(await fields(121)).toMatch(/data-testid="trigger-note"[^>]*>1\.21 is 0\.21 above/);
  });
  it("colours each slider from red to black by liquidation risk, and says the same in words to a screen reader", async () => {
    const out = await fields(118, 133);
    const t = input(out, "trigger");
    expect(t).toContain('class="t-risk"');
    expect(t).toContain('aria-valuetext="1.18, closer to the higher liquidation risk end"');
    // 1.18 is 6 of the 23 hundredths from 1.12 to 1.35.
    expect(t).toContain("--fill:color-mix(in srgb, var(--ink) 26.1%, var(--danger))");
    // The filled part: 1.18 is 5 of the 23 hundredths from 1.13 to 1.36.
    expect(t).toContain("--pct:21.74%");
    const g = input(out, "target");
    // The target is red at its lowest allowed value (1.24 here) and black at 1.60.
    expect(g).toContain('aria-valuetext="1.33, closer to the higher liquidation risk end"');
    expect(g).toContain("--fill:color-mix(in srgb, var(--ink) 25%, var(--danger))");
  });
  it("labels the defaults only Default", async () => {
    const out = await fields(115, 125);
    expect(out.match(/>Default</g)).toHaveLength(2);
    expect(await fields(118, 133)).not.toContain(">Default<");
  });
  it("warns that a low guard limit may not save the loan, only while it is below all the stock", async () => {
    expect(await form({ kind: "reading" }, { allowance: "7.5" })).toMatch(/data-testid="limit-low">A low limit may not be enough to save your loan\.</);
    expect(await form({ kind: "reading" }, { allowance: "10" })).not.toContain('data-testid="limit-low"');
  });
  it("explains the settings in a closed box, with the two lines, no promise, and a link to Known limits", async () => {
    const out = await form({ kind: "reading" });
    const box = out.match(/<details[^>]*>.*<\/details>/)?.[0] ?? "";
    expect(box).not.toMatch(/<details[^>]* open/);
    expect(box).toContain("<summary>What do these mean?</summary>");
    for (const row of [
      ["Trigger", "Steps in later. More risk of liquidation.", "Steps in sooner. May sell after a small fall."],
      ["Target", "Sells less. Leaves less room if the price keeps falling.", "Sells more. Leaves more room if the price keeps falling."],
      ["Guard limit", "A low limit may not be enough to save your loan.", "Lets Tutela sell more of the stock when it steps in."],
    ]) {
      expect(box).toContain(`<th scope="row">${row[0]}</th><td>${row[1]}</td><td>${row[2]}</td>`);
    }
    expect(box).toContain('<th scope="col">Lower</th><th scope="col">Higher</th>');
    expect(box).toContain("After the guard brings a loan back to its target, it waits 15 minutes before it can act again.");
    expect(box).toContain("A large loan may need more than one step-in.");
    expect(box).toContain("No setting removes all risk.");
    expect(box).toMatch(/<a href="#known-limits">Known limits<\/a>/);
    expect(box).not.toContain("small, so Tutela repays all");
  });
});

describe("a slider let go outside itself", () => {
  it("still ends the hold: the window hears the pointer up or cancel", () => {
    const heard: Record<string, Array<() => void>> = {};
    vi.stubGlobal("window", {
      addEventListener: (e: string, f: () => void) => (heard[e] ??= []).push(f),
      removeEventListener: (e: string, f: () => void) => (heard[e] = (heard[e] ?? []).filter((g) => g !== f)),
    });
    try {
      for (const end of ["pointerup", "pointercancel"]) {
        const onHold = vi.fn();
        const tree = RuleFields({ trigger: 118, target: 133, healthFactor: "1.40", bounds: { minTrigger: 113, maxTrigger: 136, minTargetGap: 6, maxTarget: 161 }, disabled: false, onChange: () => {}, onHold });
        (find(tree, (p) => p.id === "trigger").props as { onPointerDown: () => void }).onPointerDown();
        expect(onHold).toHaveBeenLastCalledWith(true);
        for (const f of [...(heard[end] ?? [])]) f();
        expect(onHold, end).toHaveBeenLastCalledWith(false);
        // Heard once: the listeners are gone after the hold ends.
        expect((heard.pointerup ?? []).length + (heard.pointercancel ?? []).length, end).toBe(0);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
