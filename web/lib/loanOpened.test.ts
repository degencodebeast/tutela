import { beforeEach, describe, expect, it } from "vitest";
import { writeKept } from "./kept";
import { markLoanOpened, OPENED_FOR_MS, peekLoanOpened, takeLoanOpened } from "./loanOpened";

const A = "0x00000000000000000000000000000000000000Aa";
const B = "0x00000000000000000000000000000000000000bb";

beforeEach(() => {
  writeKept(`tutela:loan-opened:${A.toLowerCase()}`, null);
  writeKept(`tutela:loan-opened:${B}`, null);
});

describe("the loan-opened mark of this tab", () => {
  it("is there after a confirmed borrow of this wallet, and only for this wallet", () => {
    markLoanOpened(A, 1_000);
    expect(peekLoanOpened(A.toLowerCase(), 1_500)).toBe(true);
    expect(peekLoanOpened(B, 1_500)).toBe(false);
  });
  it("is gone once taken: the card shows for this arrival only", () => {
    markLoanOpened(A, 1_000);
    expect(takeLoanOpened(A, 1_500)).toBe(true);
    expect(takeLoanOpened(A, 1_600)).toBe(false);
    expect(peekLoanOpened(A, 1_600)).toBe(false);
  });
  it("runs out: an old mark says nothing", () => {
    markLoanOpened(A, 1_000);
    expect(peekLoanOpened(A, 1_000 + OPENED_FOR_MS + 1)).toBe(false);
  });
  it("never comes from the address bar: with no mark there is nothing, whatever the URL says", () => {
    expect(peekLoanOpened(A, Date.now())).toBe(false);
    expect(takeLoanOpened(A, Date.now())).toBe(false);
  });
  it("ignores a mark that is not its own shape", () => {
    writeKept(`tutela:loan-opened:${A.toLowerCase()}`, "yes");
    expect(peekLoanOpened(A, Date.now())).toBe(false);
  });
});
