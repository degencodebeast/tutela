import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { find } from "../../hookHarness";
import type { EstimateState } from "@/lib/estimateText";
import { RuleFields, SetupForm } from "./SetupForm";

async function html(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
}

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
      limitsText="limits"
      estimate={estimate}
      onDraft={() => {}}
      onStart={() => {}}
    />,
  );
}

describe("SetupForm estimate", () => {
  it("labels the estimate and keeps the limit sentence beside it", async () => {
    const out = await form({ kind: "ok", symbol: "NVDAc", priceAtTrigger: "150.00", repayUsdc: "439.64", stockSold: "2.99540000", healthFactorAfter: "1.31" });
    expect(out).toContain("sells at most 7.5 NVDAc");
    expect(out).toContain('data-testid="setup-estimate"');
    expect(out).toContain("Estimate: if your health factor drops to 1.18, the guard sells up to 2.9954 NVDAc and brings your health factor to about 1.31.");
    expect(out).toContain(">estimate<");
  });
  it("names the limit the guard limit, with plain help", async () => {
    const out = await form({ kind: "reading" });
    expect(out).toContain(">Guard limit</label>");
    expect(out).toContain("The most stock the guard may withdraw in total. You can raise it later.");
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
