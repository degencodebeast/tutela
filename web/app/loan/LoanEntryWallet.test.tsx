import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { find, mount } from "../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
// A new router object on every render, as a caller that does not memoize would give: the page must not depend on its identity.
vi.mock("next/navigation", () => ({ useRouter: () => ({ ...router }) }));
const connectMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/flows", async (importOriginal) => ({ ...(await importOriginal<object>()), connect: connectMock }));
const { LoanEntry } = await import("./LoanEntry");

const ACCOUNT = "0x00000000000000000000000000000000000a0094";
const request = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  request.mockResolvedValue([ACCOUNT]);
  (globalThis as unknown as { window: unknown }).window = { ethereum: { request } };
});

describe("the Your loan page with a wallet", () => {
  it("reads the accounts once and replaces the page once, however often it draws again", async () => {
    const p = mount(LoanEntry, {});
    await p.settle();
    p.render();
    p.render();
    await p.settle();
    expect(request).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith(`/loan/${ACCOUNT}`);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("replaces the page, never pushes, when the wallet connects here", async () => {
    request.mockResolvedValue([]);
    connectMock.mockResolvedValue({ account: ACCOUNT });
    const p = mount(LoanEntry, {});
    await p.settle();
    const button = find(p.tree(), (props, type) => type === "button" && props.type === "button") as { props: { onClick: () => Promise<void> } };
    await button.props.onClick();
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith(`/loan/${ACCOUNT}`);
    expect(router.push).not.toHaveBeenCalled();
    void (null as unknown as ReactElement);
  });
});
