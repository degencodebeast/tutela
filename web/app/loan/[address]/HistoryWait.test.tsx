import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const { HistoryWait, HISTORY_READ_AGAIN_MS, HISTORY_READ_AGAIN_FOR_MS } = await import("./HistoryWait");

describe("a loan with no debt whose history is still loading reads again", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    router.refresh.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads again every 2 s while the history is loading", async () => {
    const p = mount(HistoryWait, { reading: true });
    await p.settle();
    expect(router.refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(HISTORY_READ_AGAIN_MS);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HISTORY_READ_AGAIN_MS * 2);
    expect(router.refresh).toHaveBeenCalledTimes(3);
    p.unmount();
  });
  it("stops at once when the history is complete", async () => {
    const props = { reading: true };
    const p = mount(HistoryWait, props);
    await p.settle();
    vi.advanceTimersByTime(HISTORY_READ_AGAIN_MS);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    props.reading = false;
    p.render();
    await p.settle();
    vi.advanceTimersByTime(HISTORY_READ_AGAIN_MS * 10);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    p.unmount();
  });
  it("stops after 60 s, so an index that never catches up never loops forever; the Check again link stays", async () => {
    expect(HISTORY_READ_AGAIN_FOR_MS).toBe(60_000);
    const p = mount(HistoryWait, { reading: true });
    await p.settle();
    vi.advanceTimersByTime(HISTORY_READ_AGAIN_FOR_MS);
    const atCap = router.refresh.mock.calls.length;
    expect(atCap).toBeLessThanOrEqual(HISTORY_READ_AGAIN_FOR_MS / HISTORY_READ_AGAIN_MS);
    // Each refresh draws the page again with the history still loading: that must not start a new 60 s.
    p.render();
    await p.settle();
    vi.advanceTimersByTime(HISTORY_READ_AGAIN_FOR_MS * 5);
    expect(router.refresh).toHaveBeenCalledTimes(atCap);
    p.unmount();
  });
  it("reads nothing again when the history is complete from the start", async () => {
    const p = mount(HistoryWait, { reading: false });
    await p.settle();
    vi.advanceTimersByTime(HISTORY_READ_AGAIN_FOR_MS);
    expect(router.refresh).not.toHaveBeenCalled();
    p.unmount();
  });
});
