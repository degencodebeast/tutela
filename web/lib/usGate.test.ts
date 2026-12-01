import { describe, expect, it } from "vitest";
import { decideGate, gateResponse, resolveCountry, type GateAction } from "./usGate";

const HEADER = "x-vercel-ip-country";
const onVercel = { VERCEL: "1" };

function req(headers: Record<string, string>, action = "borrow"): Request {
  return new Request(`http://localhost/api/gate?action=${action}`, { headers });
}

describe("resolveCountry on the host", () => {
  it("reads the country the host sets", () => {
    expect(resolveCountry(req({ [HEADER]: "DE" }).headers, onVercel, HEADER)).toBe("DE");
  });
  it("normalises case and spaces", () => {
    expect(resolveCountry(req({ [HEADER]: " us " }).headers, onVercel, HEADER)).toBe("US");
  });
  it("gives unknown when the header is missing, empty or not a country code", () => {
    expect(resolveCountry(req({}).headers, onVercel, HEADER)).toBe("unknown");
    expect(resolveCountry(req({ [HEADER]: "" }).headers, onVercel, HEADER)).toBe("unknown");
    expect(resolveCountry(req({ [HEADER]: "XX1" }).headers, onVercel, HEADER)).toBe("unknown");
    expect(resolveCountry(req({ [HEADER]: "DE,US" }).headers, onVercel, HEADER)).toBe("unknown");
  });
  it("ignores the dev country value on the host", () => {
    const env = { VERCEL: "1", TUTELA_DEV_COUNTRY: "DE" };
    expect(resolveCountry(req({}).headers, env, HEADER)).toBe("unknown");
  });
});

describe("resolveCountry off the host", () => {
  it("ignores a client-sent country header and gives unknown", () => {
    expect(resolveCountry(req({ [HEADER]: "DE" }).headers, {}, HEADER)).toBe("unknown");
  });
  it("uses only the server-side dev country", () => {
    const env = { TUTELA_DEV_COUNTRY: "DE" };
    expect(resolveCountry(req({ [HEADER]: "US" }).headers, env, HEADER)).toBe("DE");
  });
  it("treats VERCEL set to anything but 1 as off the host", () => {
    expect(resolveCountry(req({ [HEADER]: "DE" }).headers, { VERCEL: "0" }, HEADER)).toBe("unknown");
  });
});

describe("decideGate", () => {
  const blockedActions: GateAction[] = ["borrow", "setup", "topUp", "changeRule"];
  const openActions: GateAction[] = ["health", "repay", "withdraw", "guardOff"];
  const closedCountries = ["US", "PR", "GU", "VI", "AS", "MP", "UM", "unknown"];

  for (const country of closedCountries) {
    for (const action of blockedActions) {
      it(`blocks ${action} for ${country}`, () => expect(decideGate(action, country).allowed).toBe(false));
    }
    for (const action of openActions) {
      it(`keeps ${action} open for ${country}`, () => expect(decideGate(action, country).allowed).toBe(true));
    }
  }
  for (const action of blockedActions) {
    it(`allows ${action} for DE`, () => expect(decideGate(action, "DE").allowed).toBe(true));
  }
});

describe("gateResponse", () => {
  it("allows borrow from an allowed country on the host", async () => {
    const res = gateResponse(req({ [HEADER]: "DE" }), onVercel, HEADER);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ action: "borrow", allowed: true });
  });
  it("blocks borrow from the US on the host", async () => {
    const res = gateResponse(req({ [HEADER]: "US" }), onVercel, HEADER);
    expect(await res.json()).toEqual({ action: "borrow", allowed: false });
  });
  it("blocks borrow when the country is unknown", async () => {
    const res = gateResponse(req({}), onVercel, HEADER);
    expect(await res.json()).toEqual({ action: "borrow", allowed: false });
  });
  it("blocks borrow when a client forges an allowed country off the host", async () => {
    const res = gateResponse(req({ [HEADER]: "DE" }), {}, HEADER);
    expect(await res.json()).toEqual({ action: "borrow", allowed: false });
  });
  it("keeps repay open for a US visitor", async () => {
    const res = gateResponse(req({ [HEADER]: "US" }, "repay"), onVercel, HEADER);
    expect(await res.json()).toEqual({ action: "repay", allowed: true });
  });
  it("refuses an unknown action with 400", () => {
    expect(gateResponse(req({ [HEADER]: "DE" }, "swap"), onVercel, HEADER).status).toBe(400);
    expect(gateResponse(new Request("http://localhost/api/gate"), onVercel, HEADER).status).toBe(400);
  });
});

describe("the site action", () => {
  it("is closed for the US and unknown, open elsewhere", () => {
    expect(decideGate("site", "US").allowed).toBe(false);
    expect(decideGate("site", "unknown").allowed).toBe(false);
    expect(decideGate("site", "DE").allowed).toBe(true);
  });
});
