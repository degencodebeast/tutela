import { shortAddress } from "@/lib/shortAddress";
import { CopyAddressButton } from "../../CopyAddressButton";

/** The loan page's h1: the short address (the full one in its title), with a Copy button for the full address, as the borrow page. */
export function LoanHeading({ address }: { address: string }) {
  return (
    <div className="t-addr-head">
      <h1 style={{ fontSize: 20, margin: 0 }}>
        Loan{" "}
        <span className="mono" title={address}>
          {shortAddress(address)}
        </span>
      </h1>
      <CopyAddressButton address={address} />
    </div>
  );
}
