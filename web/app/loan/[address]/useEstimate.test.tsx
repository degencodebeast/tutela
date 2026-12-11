import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const { ESTIMATE_PAUSE_MS, useEstimate } = await import("./useEstimate");

const A = "0x00000000000000000000000000000000000A0101";
type Props = { trigger: number; holding: boolean; loan?: string };
function Probe(props: Props) {
  const state = useEstimate(A, 5, props.trigger, 125, 1_000_000_000n, true, props.holding, props.loan);
  return <p>{state.kind}</p>;
}
const body = { stockSymbol: "NVDAc", priceAtTrigger: "1", repayUsdc: "1", stockSold: "1", healthFactorAfter: "1.25" };

const fetchMock = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset().mockImplementation(async () => new Response(JSON.stringify(body)));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the setup estimate while the sliders move", () => {
  it("waits about 400 ms after the last change", () => {
    expect(ESTIMATE_PAUSE_MS).toBe(400);
  });
  it("50 quick slider steps send one request, after the rest", async () => {
    const props: Props = { trigger: 112, holding: false };
    const p = mount(Probe, props);
    for (let i = 0; i < 50; i++) {
      props.trigger = 112 + (i % 20);
      p.render();
      await p.settle();
      vi.advanceTimersByTime(350);
    }
    expect(fetchMock).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(ESTIMATE_PAUSE_MS);
    await p.settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("sends nothing while a slider is held, even when it stays still, and one request after it is let go", async () => {
    const props: Props = { trigger: 112, holding: true };
    const p = mount(Probe, props);
    props.trigger = 118;
    p.render();
    await p.settle();
    vi.advanceTimersByTime(2_000);
    await p.settle();
    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(p.tree()).toMatchObject({ props: { children: "reading" } });
    props.holding = false;
    p.render();
    await p.settle();
    vi.advanceTimersByTime(ESTIMATE_PAUSE_MS);
    await p.settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("asks nothing again when a slider is let go at the value it already has an answer for", async () => {
    const props: Props = { trigger: 112, holding: false };
    const p = mount(Probe, props);
    vi.advanceTimersByTime(ESTIMATE_PAUSE_MS);
    await p.settle();
    await p.settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    props.holding = true;
    p.render();
    await p.settle();
    props.holding = false;
    p.render();
    await p.settle();
    vi.advanceTimersByTime(2_000);
    await p.settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(p.tree()).toMatchObject({ props: { children: "ok" } });
  });
  it("asks again at the same values when the loan changed, so an answer for the old loan never stays", async () => {
    const props: Props = { trigger: 120, holding: false, loan: "debt 100" };
    const p = mount(Probe, props);
    await p.settle();
    vi.advanceTimersByTime(ESTIMATE_PAUSE_MS);
    await p.settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    props.loan = "debt 40";
    p.render();
    await p.settle();
    expect(p.tree()).toMatchObject({ props: { children: "reading" } });
    vi.advanceTimersByTime(ESTIMATE_PAUSE_MS);
    await p.settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(p.tree()).toMatchObject({ props: { children: "ok" } });
  });
  it("cancels the older request when the values change", async () => {
    const props: Props = { trigger: 112, holding: false };
    const p = mount(Probe, props);
    vi.advanceTimersByTime(ESTIMATE_PAUSE_MS);
    await p.settle();
    const first = fetchMock.mock.calls[0]?.[1] as { signal: AbortSignal };
    props.trigger = 120;
    p.render();
    await p.settle();
    expect(first.signal.aborted).toBe(true);
  });
});
