import { describe, expect, it } from "vitest";
import { cellSegments, tableAfter } from "./readmeTable";

describe("README table reader", () => {
  it("splits a cell into text, code and link segments", () => {
    expect(cellSegments("run `a \\| b` then [the file](FORK_FACTS.md), line 6 and [top](#owner-powers)")).toEqual([
      { t: "text", v: "run " },
      { t: "code", v: "a | b" },
      { t: "text", v: " then " },
      { t: "file", label: "the file", path: "FORK_FACTS.md" },
      { t: "text", v: ", line 6 and " },
      { t: "anchor", label: "top", id: "owner-powers" },
    ]);
  });
  it("reads the rows of the first table after a marker line", () => {
    const md = ["intro", "", "## Head", "", "| A | B |", "| --- | --- |", "| 1 | `x \\| y` |", "| 2 | 3 |", "", "after"].join("\n");
    expect(tableAfter(md, "## Head")).toEqual({ header: ["A", "B"], rows: [["1", "`x \\| y`"], ["2", "3"]] });
  });
  it("stops at a missing marker", () => {
    expect(() => tableAfter("no table", "## Nope")).toThrow(/marker/);
  });
});
