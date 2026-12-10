import { beforeEach, describe, expect, it, vi } from "vitest";
import { find, mount } from "../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ ...router }) }));
// The site's wallet as the entry sees it: a test sets the account.
const site = vi.hoisted(() => ({ snap: { ready: true, account: null as string | null, chainId: 8453, connecting: false, error: null, setup: true, wallets: [], picking: false } }));
const store = vi.hoisted(() => ({ change: vi.fn(), disconnect: vi.fn() }));
vi.mock("../useSiteWallet", () => ({ useSiteWallet: () => ({ snap: site.snap, store }) }));
const { EntryWallet } = await import("../EntryWallet");

const ACCOUNT = "0x00000000000000000000000000000000000A0094";
const OTHER = "0x00000000000000000000000000000000000B0095";

beforeEach(() => {
  vi.clearAllMocks();
  site.snap = { ...site.snap, account: ACCOUNT, chainId: 8453 };
});

const go = vi.fn();
const button = (p: ReturnType<typeof mount>, label: string) => find(p.tree(), (props, type) => type === "button" && props.children === label) as { props: { onClick: () => void } };

describe("a front door with a wallet that is already connected", () => {
  it("names the wallet and never goes on by itself, however often it draws", async () => {
    const p = mount(EntryWallet, { goLabel: "Open the loan of this wallet", go, connectClass: "x" });
    await p.settle();
    p.render();
    await p.settle();
    expect(go).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("goes on with the account shown when the user asks, and follows an account change first", async () => {
    const p = mount(EntryWallet, { goLabel: "Open the loan of this wallet", go, connectClass: "x" });
    site.snap = { ...site.snap, account: OTHER };
    p.render();
    button(p, "Open the loan of this wallet").props.onClick();
    expect(go).toHaveBeenCalledWith(OTHER);
  });

  it("offers Change wallet and Disconnect", async () => {
    const p = mount(EntryWallet, { goLabel: "Borrow with this wallet", go, connectClass: "x" });
    button(p, "Change wallet").props.onClick();
    button(p, "Disconnect").props.onClick();
    expect(store.change).toHaveBeenCalledTimes(1);
    expect(store.disconnect).toHaveBeenCalledTimes(1);
  });
});
