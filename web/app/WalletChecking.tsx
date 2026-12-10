/** The one neutral state of a wallet page while the wallet is checked: never a connect step, never a page for no wallet. */
export function WalletChecking() {
  return (
    <section className="t-panel t-msg" data-testid="wallet-checking" aria-busy="true">
      <p role="status" style={{ margin: 0 }}>
        Checking your wallet
      </p>
    </section>
  );
}
