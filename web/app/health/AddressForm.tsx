/** Plain form (`bare`: the loading page shows only the box and the button, so no sentence is on the page twice): the browser sends it, the server redirects to the address link. It works without a wallet or script. */
export function AddressForm({ defaultValue = "", bare = false }: { defaultValue?: string; bare?: boolean }) {
  return (
    <>
    {bare ? null : <p className="t-lead t-find-lead">Paste a wallet address to see how close its stock loan is to liquidation. You don&apos;t need to connect a wallet.</p>}
    <form className="t-find" action="/health" method="get">
      <label htmlFor="addrP">Wallet address</label>
      <div className="row">
        <input id="addrP" name="address" defaultValue={defaultValue} required spellCheck={false} autoComplete="off" />
        <button className="t-primary" type="submit">
          Check a loan
        </button>
      </div>
      {bare ? null : <p>Works with any Base wallet. We never list or rank loans.</p>}
    </form>
    </>
  );
}
