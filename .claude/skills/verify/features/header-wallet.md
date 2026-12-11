# Header wallet

## Sub-features

- One wallet connection for the whole site (`web/lib/walletStore.ts`, built in `web/lib/siteWallet.ts`): one chosen wallet, one account, one chain. The header, the loan page, the borrow screen and the unknown-result notice all use it.
- Which connection a build uses (`web/lib/walletDriver.ts`): Privy (wallet login only, no embedded wallets, Base only) when `NEXT_PUBLIC_PRIVY_APP_ID` is set; none when it is not, and the header then says `Wallet connection is not set up` (`wallet-not-set-up`); the test wallets (EIP-6963 and `window.ethereum`) when the build has `TUTELA_TEST_WALLET=1`. `next.config.ts` and the server start check refuse that flag with the mainnet config or on Vercel.
- Privy loads only in the browser (`web/app/WalletRoot.tsx`, `next/dynamic` with no SSR) and only when a wallet is needed: a press on `Connect wallet`, or a remembered choice to read again. Every send goes through the provider of the wallet Privy connected, never `window.ethereum`.
- Not connected: `Connect wallet` at the right of the header. Privy build: Privy's window. Test build: with one wallet that wallet's prompt; with several a short list (`wallet-list`) by name and icon; a wallet that does not announce itself is "Browser wallet". No wallet: "No wallet found in this browser. Install a wallet that works with Base, then reload."
- The top row: the Base mark, the theme button (`theme-button`, one 44 px button: "Switch to dark mode" or "Switch to light mode"), then the wallet at the far right. While the wallet is checked the header holds its place (`wallet-wait`), and `/loan` and `/borrow` show `Checking your wallet` (`wallet-checking`), never the connect step.
- Connected: the short address chip (`wallet-chip`) opens a menu: `Copy address`, `Change wallet`, `Switch to Base` (on another network only), `Disconnect`. On another network the header shows `Wrong network` (`wrong-network-badge`). Keyboard: Enter opens it on the first item, the arrows, Home and End move, Escape closes it and gives focus back to the chip, Tab and a click outside close it. `wallet-said` says "Address copied." or "Wallet disconnected.".
- The choice is kept in `localStorage` (`tutela:wallet`, by the wallet's rdns). A reload reads that wallet again, with no prompt. With no kept choice the page never reads an account, even one the wallet allowed before.
- `/borrow` and `/loan` go straight to `/borrow/<that wallet>` and `/loan/<that wallet>` (a replace) for the wallet the header shows, with `Opening the borrow page` or `Opening your loan` (`borrow-opening`, `loan-opening`) until the page arrives, and a plain link to it after 8 s. They never flash the intro plate or the connect step. An account the wallet only allowed before, never chosen on this site, shows the connect step. The page has no wallet buttons of its own: Change wallet and Disconnect are in the header menu.
- Disconnect keeps `off` there: until the user connects again, no page reads the account, so a reload stays disconnected. The page also asks the wallet for `wallet_revokePermissions` where it has it.
- A disconnect, an account change or a network change never ends a send nor its lock: the `result-unknown` notice stays, the send buttons stay off, and a connect again does not unlock them.
- The 404 shows the chip of a connected wallet and no `Connect wallet` button.

## How to get to it (user POV)

Open any page with the header (`/health`), press `Connect wallet` at the top right, then press the address.

## Driving it with Playwright

`web/e2e/header-wallet.spec.ts` (read project). The Playwright configs build with `TUTELA_TEST_WALLET=1`, so the page uses the stub wallets, not Privy. Only a real browser with Privy and a real app id proves Privy's window, its wallet list and its reconnect. It needs no fork: its stub wallets answer `eth_chainId` themselves (`chain: "0x2105"`). `installWallet(page, account, look)` in `web/e2e/wallet.ts` can announce a wallet with EIP-6963 (`announce`), leave it off `window.ethereum` (`inject: false`) under its own `key`, and keep the shared account over a reload (`remember`). Each stub records the methods the page asked (`asked`). `connectInHeader(page, account)` presses the header's button: a page can show a second `Connect wallet` in its own form, so a spec scopes the click to the banner. The pending-send case is in `web/e2e/loan-guard.spec.ts` (a turn-off whose receipt cannot be read). Screenshots: `logs/header-wallet-<width>-<scheme>.png`.
