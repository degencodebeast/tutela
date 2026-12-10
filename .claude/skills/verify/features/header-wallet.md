# Header wallet

## Sub-features

- One wallet connection for the whole site (`web/lib/walletStore.ts`): one chosen wallet, one account, one chain. The header, the loan page, the borrow screen and the unknown-result notice all use it.
- Not connected: `Connect wallet` at the right of the header. With one wallet in the browser it opens that wallet's prompt. With several wallets (EIP-6963 announces) it first opens a short list (`wallet-list`), by name and icon. A wallet that does not announce itself is found on `window.ethereum` as "Browser wallet". No wallet: "No wallet found in this browser. Install a wallet that works with Base, then reload."
- Connected: the short address chip (`wallet-chip`, a button) opens a menu with `Copy address` and `Disconnect`. Keyboard: Enter opens it on the first item, the arrows, Home and End move, Escape closes it and gives focus back to the chip, Tab and a click outside close it. `wallet-said` (a status region) says "Address copied." or "Wallet disconnected.".
- The choice is kept in `localStorage` (`tutela:wallet`, by the wallet's rdns). A reload connects again through that wallet only, with no prompt. With no kept choice the page reads the account only when there is exactly one wallet.
- Disconnect keeps `off` there: until the user connects again, no page reads the account, so a reload stays disconnected. The page also asks the wallet for `wallet_revokePermissions` where it has it.
- A disconnect, an account change or a network change never ends a send nor its lock: the `result-unknown` notice stays, the send buttons stay off, and a connect again does not unlock them.
- The 404 shows the chip of a connected wallet and no `Connect wallet` button.

## How to get to it (user POV)

Open any page with the header (`/health`), press `Connect wallet` at the top right, then press the address.

## Driving it with Playwright

`web/e2e/header-wallet.spec.ts` (read project). It needs no fork: its stub wallets answer `eth_chainId` themselves (`chain: "0x2105"`). `installWallet(page, account, look)` in `web/e2e/wallet.ts` can announce a wallet with EIP-6963 (`announce`), leave it off `window.ethereum` (`inject: false`) under its own `key`, and keep the shared account over a reload (`remember`). Each stub records the methods the page asked (`asked`). `connectInHeader(page, account)` presses the header's button: a page can show a second `Connect wallet` in its own form, so a spec scopes the click to the banner. The pending-send case is in `web/e2e/loan-guard.spec.ts` (a turn-off whose receipt cannot be read). Screenshots: `logs/header-wallet-<width>-<scheme>.png`.
