import drill from "../../docs/drill/drill.json";
import { mainnetLinks, type MainnetValues } from "./judgeLinks";
import { amountText } from "./receiptView";

export type DrillStep = { name: string; block: number; healthFactor: string; oraclePrice: string; note: string | null };
export type DrillView = {
  label: string;
  steps: DrillStep[];
  receipt: { label: string; value: string }[];
  mainnetReceipt: { hash: string; href: string } | null;
};

/** The recorded drill (docs/drill/drill.json) as text for the page. Fork data only: the mainnet receipt link comes from `values`. */
export function drillView(values: MainnetValues): DrillView {
  const steps = drill.steps.map((s) => {
    const note = "note" in s ? s.note : "keeper" in s ? s.keeper : null;
    return {
      name: s.name,
      block: s.block,
      healthFactor: amountText(BigInt(s.healthFactor), 18, 4),
      oraclePrice: amountText(BigInt(s.oraclePrice), 8, 2),
      note: note ?? null,
    };
  });
  const r = drill.protect.receipt;
  const usdc = (v: string) => `${amountText(BigInt(v), 6, 2)} USDC`;
  return {
    label: `recorded on a copy of Base (not real money) at block ${drill.pinnedForkBlock.toLocaleString("en-US")}`,
    steps,
    receipt: [
      { label: "Repaid", value: usdc(r.repay) },
      { label: "USDC received", value: usdc(r.usdcReceived) },
      { label: "Fee", value: usdc(r.fee) },
      { label: "Tip", value: usdc(r.tip) },
      { label: "Health factor before", value: amountText(BigInt(r.healthFactorBefore), 18, 4) },
      { label: "Health factor after", value: amountText(BigInt(r.healthFactorAfter), 18, 4) },
    ],
    mainnetReceipt: mainnetLinks(values).receipt,
  };
}
