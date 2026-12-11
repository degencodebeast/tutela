import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RiskCard } from "./RiskCard";

describe("the risk card", () => {
  it("is a warning with an icon, a bold title and its lines, in a live region that is always there", () => {
    const out = renderToStaticMarkup(
      <RiskCard warning={{ blocked: false, title: "This leaves little room", lines: ["Your health factor would fall to 1.45. A price fall could put your loan at risk."] }} testIds={{ blocked: "borrow-blocked", room: "borrow-risk" }} />,
    );
    expect(out).toMatch(/^<div role="status" aria-live="polite">/);
    expect(out).toContain('data-testid="borrow-risk"');
    expect(out).toContain('<i aria-hidden="true"></i>');
    expect(out).toContain("<strong>This leaves little room</strong>");
    expect(out).toContain("<p>Your health factor would fall to 1.45. A price fall could put your loan at risk.</p>");
  });
  it("uses the blocked test id when the action is blocked, and is an empty live region with no warning", () => {
    expect(renderToStaticMarkup(<RiskCard warning={{ blocked: true, title: "This amount is too risky", lines: ["a", "b"] }} testIds={{ blocked: "borrow-blocked", room: "borrow-risk" }} />)).toContain(
      'data-testid="borrow-blocked"',
    );
    expect(renderToStaticMarkup(<RiskCard warning={null} testIds={{ blocked: "borrow-blocked", room: "borrow-risk" }} />)).toBe('<div role="status" aria-live="polite"></div>');
  });
});
