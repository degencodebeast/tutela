"use client";

import { PrivyProvider, useConnectWallet, useModalStatus, usePrivy, useWallets, type ConnectedWallet } from "@privy-io/react-auth";
import { createConfig, WagmiProvider } from "@privy-io/wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { Chain } from "viem";
import { http } from "wagmi";
import type { Eip1193 } from "@/lib/flows";
import { privyEvents } from "@/lib/privyBridge";
import { SITE_CHAIN_ID } from "@/lib/siteChain";
import { privyLoaded } from "@/lib/siteWallet";
import { cleanInfo, type FoundWallet, type WalletStore } from "@/lib/walletStore";

// Base as plain data: Privy keeps its own copy of viem, so no object made by the page's viem goes into it.
const base: Chain = {
  id: SITE_CHAIN_ID,
  name: "Base",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://mainnet.base.org"] } },
  blockExplorers: { default: { name: "Basescan", url: "https://basescan.org" } },
};

const wagmiConfig = createConfig({ chains: [base], transports: { [base.id]: http() } });

/** A Privy wallet as the site's store sees it: its app (rdns) names it, its address is only read from the wallet itself. */
async function found(w: ConnectedWallet): Promise<FoundWallet | null> {
  const info = cleanInfo({ uuid: `privy:${w.meta.id}`, name: w.meta.name, rdns: w.meta.id, icon: typeof w.meta.icon === "string" ? w.meta.icon : "" });
  if (!info) return null;
  return { info, provider: (await w.getEthereumProvider()) as unknown as Eip1193 };
}

function Bridge({ store }: { store: WalletStore }) {
  const { wallets, ready } = useWallets();
  const events = useMemo(() => privyEvents(store), [store]);
  const { isOpen } = useModalStatus();
  useEffect(() => events.modal(isOpen), [events, isOpen]);
  const { connectWallet } = useConnectWallet({
    onSuccess: ({ wallet }) => {
      if (wallet.type !== "ethereum") return store.failed(null);
      void found(wallet as ConnectedWallet).then((w) => (w ? store.adopt(w) : store.failed(null)), (err) => store.failed(err));
    },
    onError: (code) => events.error(code),
  });
  const { logout, ready: privyReady } = usePrivy();
  useEffect(() => {
    // Its window opens only once Privy is ready. Disconnect ends Privy's own session too, so nothing of it stays behind.
    if (!privyReady) return;
    privyLoaded(() => connectWallet({ walletChainType: "ethereum-only" }), logout);
    return () => privyLoaded(null);
  }, [connectWallet, logout, privyReady]);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void Promise.all(wallets.filter((w) => w.type === "ethereum").map((w) => found(w).catch(() => null))).then((list) => {
      if (!live) return;
      store.offer(list.filter((w): w is FoundWallet => w !== null));
      store.settle();
    });
    return () => {
      live = false;
    };
  }, [ready, wallets, store]);
  return null;
}

/** Privy, loaded only in the browser and only when the page needs a wallet: wallet login only, no embedded wallets, Base only. */
export default function PrivyRoot({ appId, store }: { appId: string; store: WalletStore }) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <PrivyProvider
      appId={appId}
      config={{
        loginMethods: ["wallet"],
        embeddedWallets: { ethereum: { createOnLogin: "off" }, solana: { createOnLogin: "off" } },
        defaultChain: base,
        supportedChains: [base],
        appearance: { walletChainType: "ethereum-only", walletList: ["detected_wallets"] },
      }}
    >
      <QueryClientProvider client={queryClient}>
        <WagmiProvider config={wagmiConfig}>
          <Bridge store={store} />
        </WagmiProvider>
      </QueryClientProvider>
    </PrivyProvider>
  );
}
