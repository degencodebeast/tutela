/** Plain form: the browser sends it, the server redirects to the address link. It works without a wallet or script. */
export function AddressForm({ defaultValue = "" }: { defaultValue?: string }) {
  return (
    <>
    <p className="t-lead t-find-lead">See how close any loan on Aave V4&apos;s stock market on Base is to liquidation. No wallet needed.</p>
    <form className="t-find" action="/health" method="get">
      <label htmlFor="addrP">Base address</label>
      <div className="row">
        <input id="addrP" name="address" defaultValue={defaultValue} required spellCheck={false} autoComplete="off" />
        <button className="t-primary" type="submit">
          Check loan
        </button>
      </div>
      <p>Paste any Base address. We never list or rank loans.</p>
    </form>
    </>
  );
}
