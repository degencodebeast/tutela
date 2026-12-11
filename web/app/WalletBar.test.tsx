import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WalletBar, type WalletConnection } from "./WalletConnection";

describe("the wallet line of a loan page", () => {
  it("with another wallet connected, says this is not its loan and which wallet to connect, shortened", () => {
    const w = { conn: {}, isOwner: false, onRightNetwork: true, connectError: null, onSwitch: () => {} } as unknown as WalletConnection;
    const out = renderToStaticMarkup(<WalletBar w={w} address="0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" />);
    expect(out).toContain("This isn&#x27;t the connected wallet&#x27;s loan. To change it, connect 0x15d3...6A65.");
  });
});
