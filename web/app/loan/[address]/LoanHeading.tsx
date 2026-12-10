import { shortAddress } from "@/lib/shortAddress";

/** The loan page's h1: the full address, and below 720 px the short one in its place (design.css shows one of the two). */
export function LoanHeading({ address }: { address: string }) {
  return (
    <h1 style={{ overflowWrap: "anywhere", fontSize: 20, margin: "0 0 4px" }}>
      Loan <span className="mono t-addr-long">{address}</span>
      <span className="mono t-addr-short">{shortAddress(address)}</span>
    </h1>
  );
}
