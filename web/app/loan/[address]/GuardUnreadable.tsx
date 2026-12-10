import type { ReactNode } from "react";
import { ForkLabel } from "../../ForkLabel";

/** The loan page when the guard could not be read at all: the message, and what the loan view still says (the Liquidated panel, the protect line). */
export function GuardUnreadable({ message, liquidated, line }: { message: string | null; liquidated: ReactNode; line: ReactNode }) {
  return (
    <>
      <ForkLabel />
      {liquidated}
      <section className="t-panel t-msg" role="alert">
        <p>{message}</p>
      </section>
      {line}
    </>
  );
}
