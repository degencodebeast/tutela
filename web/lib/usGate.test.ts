import { describe, expect, it } from "vitest";
import {
  decideGate,
  gateResponse,
  isKnownUaRegion,
  normaliseRegion,
  REGION_HEADER,
  resolveCountry,
  resolveRegion,
  UA_REGIONS,
  type GateAction,
} from "./usGate";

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

describe("sanctioned countries and regions", () => {
  it("closes CU, IR, KP and SY for the site and for borrow", () => {
    for (const c of ["CU", "IR", "KP", "SY"]) {
      expect(decideGate("site", c).allowed).toBe(false);
      expect(decideGate("borrow", c).allowed).toBe(false);
    }
  });
  it("closes the four Ukrainian regions in both header forms, any case", () => {
    for (const r of ["43", "40", "14", "09", "UA-43", "ua-40", " UA-14 ", "ua-09"]) {
      expect(decideGate("site", "UA", normaliseRegion(r)).allowed).toBe(false);
    }
  });
  it("keeps the Ukrainian regions off the closed list open", () => {
    for (const r of ["30", "46", "UA-46", "ua-30", "05", "77"]) {
      expect(decideGate("site", "UA", normaliseRegion(r)).allowed).toBe(true);
    }
  });
  it("closes UA for any value that is not one of the 27 ISO codes", () => {
    for (const r of ["043", "4", "00", "99", "kv", "", "   ", "<x>", "43,40", "UA-", "ABCD", null, undefined]) {
      expect(decideGate("site", "UA", normaliseRegion(r)).allowed).toBe(false);
    }
    expect(decideGate("site", "UA").allowed).toBe(false);
  });
  it("accepts each of the 27 codes as known", () => {
    expect(UA_REGIONS).toHaveLength(27);
    for (const r of UA_REGIONS) expect(isKnownUaRegion(r)).toBe(true);
    expect(isKnownUaRegion("043")).toBe(false);
  });
  it("reads a region of 1 to 3 letters or digits, after trim, upper-case and a UA- prefix", () => {
    expect(normaliseRegion(" ua-43 ")).toBe("43");
    expect(normaliseRegion("kv")).toBe("KV");
    expect(normaliseRegion("4")).toBe("4");
    expect(normaliseRegion("043")).toBe("043");
  });
  it("does not close non-UA visitors for a closed code, a missing or a junk region", () => {
    expect(decideGate("site", "DE", "43").allowed).toBe(true);
    expect(decideGate("site", "DE").allowed).toBe(true);
    expect(decideGate("site", "DE", normaliseRegion("<x>")).allowed).toBe(true);
    expect(decideGate("site", "PL", normaliseRegion("")).allowed).toBe(true);
    expect(decideGate("site", "PL", normaliseRegion("043")).allowed).toBe(true);
  });
  it("does not close the same region code in another country", () => {
    expect(decideGate("site", "DE", "43").allowed).toBe(true);
  });
  it("reads the region only from the host, and the dev region only off the host", () => {
    const h = new Headers({ [REGION_HEADER]: "43" });
    expect(resolveRegion(h, { VERCEL: "1" })).toBe("43");
    expect(resolveRegion(h, { VERCEL: "1", TUTELA_DEV_REGION: "14" })).toBe("43");
    expect(resolveRegion(h, {})).toBe("unknown");
    expect(resolveRegion(new Headers(), { VERCEL: "1" })).toBe("unknown");
    expect(resolveRegion(h, { TUTELA_DEV_REGION: "UA-14" })).toBe("14");
  });
});
