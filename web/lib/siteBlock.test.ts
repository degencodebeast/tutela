import { describe, expect, it } from "vitest";
import { decideSite, EXEMPT_PATHS } from "./siteBlock";

const HEADER = "x-vercel-ip-country";
const onVercel = { VERCEL: "1" };

function decide(pathname: string, headers: Record<string, string>, env: Record<string, string>) {
  return decideSite({ pathname, headers: new Headers(headers), env, headerName: HEADER }).kind;
}

function reason(headers: Record<string, string>, env: Record<string, string>) {
  const d = decideSite({ pathname: "/", headers: new Headers(headers), env, headerName: HEADER });
  return d.kind === "page" ? d.reason : d.kind;
}

const routes = {
  page: "/loan/0x000000000000000000000000000000000000dEaD",
  start: "/",
  api: "/api/gate",
  nextAsset: "/_next/static/chunks/app.js",
  nextData: "/_next/data/abc/index.json",
  nextImage: "/_next/image",
};

describe("a US visitor on the host", () => {
  const us = { [HEADER]: "US" };
  it("gets the region page for each page route", () => {
    expect(decide(routes.page, us, onVercel)).toBe("page");
    expect(decide(routes.start, us, onVercel)).toBe("page");
  });
  it("gets 403 for /api and _next routes", () => {
    for (const p of [routes.api, routes.nextAsset, routes.nextData, routes.nextImage]) {
      expect(decide(p, us, onVercel)).toBe("deny");
    }
  });
  it("can load the region page and the Terms page", () => {
    for (const p of EXEMPT_PATHS) expect(decide(p, us, onVercel)).toBe("allow");
  });
  it("is blocked in every closed territory", () => {
    for (const c of ["PR", "GU", "VI", "AS", "MP", "UM"]) {
      expect(decide(routes.page, { [HEADER]: c }, onVercel)).toBe("page");
    }
  });
  it("is blocked on a preview host the same as on production", () => {
    const headers = { [HEADER]: "US", host: "tutela-git-x-team.vercel.app" };
    expect(decide(routes.page, headers, onVercel)).toBe("page");
    expect(decide(routes.api, headers, onVercel)).toBe("deny");
  });
});

describe("a non-US visitor on the host", () => {
  it("is allowed on every route type", () => {
    for (const p of Object.values(routes)) expect(decide(p, { [HEADER]: "DE" }, onVercel)).toBe("allow");
  });
});

describe("a missing or malformed header on the host fails closed", () => {
  it("blocks with no header, an empty header or a bad code", () => {
    expect(decide(routes.page, {}, onVercel)).toBe("page");
    expect(decide(routes.api, { [HEADER]: "" }, onVercel)).toBe("deny");
    expect(decide(routes.page, { [HEADER]: "XX1" }, onVercel)).toBe("page");
  });
});

describe("off the host", () => {
  it("ignores a client-sent country header", () => {
    const env = { TUTELA_DEV_COUNTRY: "DE" };
    expect(decide(routes.page, { [HEADER]: "US" }, env)).toBe("allow");
    expect(decide(routes.api, { [HEADER]: "US" }, env)).toBe("allow");
  });
  it("uses TUTELA_DEV_COUNTRY", () => {
    expect(decide(routes.page, {}, { TUTELA_DEV_COUNTRY: "US" })).toBe("page");
    expect(decide(routes.api, {}, { TUTELA_DEV_COUNTRY: "US" })).toBe("deny");
    expect(decide(routes.page, {}, { TUTELA_DEV_COUNTRY: "DE" })).toBe("allow");
  });
  it("fails closed with no dev country, even for a forged allowed header", () => {
    expect(decide(routes.page, { [HEADER]: "DE" }, {})).toBe("page");
  });
  it("gives the dev country no effect on the host", () => {
    expect(decide(routes.page, { [HEADER]: "US" }, { VERCEL: "1", TUTELA_DEV_COUNTRY: "DE" })).toBe("page");
  });
});

describe("the exempt list matches exact paths only", () => {
  it("blocks near-miss paths for a US visitor", () => {
    const us = { [HEADER]: "US" };
    for (const p of ["/terms-x", "/region/x", "/terms/x", "/regions", "/Terms", "/terms.html", "/region/"]) {
      expect(decide(p, us, onVercel)).toBe("page");
    }
  });
});

describe("the reason on the region page", () => {
  it("says the location is unconfirmed for a missing, empty or junk header", () => {
    expect(reason({}, onVercel)).toBe("unconfirmed");
    expect(reason({ [HEADER]: "" }, onVercel)).toBe("unconfirmed");
    expect(reason({ [HEADER]: "junk" }, onVercel)).toBe("unconfirmed");
    expect(reason({}, {})).toBe("unconfirmed");
  });
  it("gives the normal text for a known US or sanctioned country", () => {
    expect(reason({ [HEADER]: "US" }, onVercel)).toBe("closed");
    expect(reason({ [HEADER]: "IR" }, onVercel)).toBe("closed");
  });
});

describe("sanctioned places", () => {
  const regionHeader = "x-vercel-ip-country-region";
  it("blocks CU, IR, KP and SY on every route type", () => {
    for (const c of ["CU", "IR", "KP", "SY"]) {
      expect(decide("/", { [HEADER]: c }, onVercel)).toBe("page");
      expect(decide("/api/gate", { [HEADER]: c }, onVercel)).toBe("deny");
    }
  });
  it("blocks the four Ukrainian regions, and allows the rest of Ukraine", () => {
    for (const r of ["43", "UA-40", "ua-14", "09"]) {
      expect(decide("/", { [HEADER]: "UA", [regionHeader]: r }, onVercel)).toBe("page");
    }
    expect(decide("/", { [HEADER]: "UA", [regionHeader]: "46" }, onVercel)).toBe("allow");
    expect(decide("/", { [HEADER]: "UA", [regionHeader]: "30" }, onVercel)).toBe("allow");
  });
  it("blocks UA with a missing, empty or malformed region, with the region text", () => {
    for (const r of [undefined, "", "<x>", "043", "4", "00", "99", "kv", "43,40", "junk"]) {
      const headers: Record<string, string> = { [HEADER]: "UA" };
      if (r !== undefined) headers[regionHeader] = r;
      expect(decide("/", headers, onVercel)).toBe("page");
      expect(decide("/api/gate", headers, onVercel)).toBe("deny");
      expect(reason(headers, onVercel)).toBe("region-unconfirmed");
    }
  });
  it("gives the normal text for a closed Ukrainian region", () => {
    expect(reason({ [HEADER]: "UA", [regionHeader]: "UA-43" }, onVercel)).toBe("closed");
  });
  it("allows other countries with a closed code, a missing or a junk region", () => {
    for (const r of [undefined, "43", "<x>"]) {
      const headers: Record<string, string> = { [HEADER]: "DE" };
      if (r !== undefined) headers[regionHeader] = r;
      expect(decide("/", headers, onVercel)).toBe("allow");
    }
  });
  it("ignores a client-sent region header off the host", () => {
    const env = { TUTELA_DEV_COUNTRY: "UA", TUTELA_DEV_REGION: "46" };
    expect(decide("/", { [HEADER]: "UA", [regionHeader]: "43" }, env)).toBe("allow");
    expect(reason({ [regionHeader]: "30" }, { TUTELA_DEV_COUNTRY: "UA" })).toBe("region-unconfirmed");
    expect(decide("/", {}, { TUTELA_DEV_COUNTRY: "UA", TUTELA_DEV_REGION: "UA-43" })).toBe("page");
  });
});

describe("the log line for a blocked UA request", () => {
  const regionHeader = "x-vercel-ip-country-region";
  function logOf(headers: Record<string, string>, pathname = "/") {
    const d = decideSite({ pathname, headers: new Headers(headers), env: onVercel, headerName: HEADER });
    return d.kind === "allow" ? undefined : d.log;
  }
  it("holds only the raw region, escaped", () => {
    expect(logOf({ [HEADER]: "UA", [regionHeader]: "043" })).toBe('blocked UA region "043"');
    expect(logOf({ [HEADER]: "UA", [regionHeader]: "43" }, "/api/gate")).toBe('blocked UA region "43"');
    expect(logOf({ [HEADER]: "UA" })).toBe('blocked UA region ""');
  });
  it("cannot be forged by the header value", () => {
    const line = logOf({ [HEADER]: "UA", [regionHeader]: 'x"\u0001\t y\\' }) ?? "";
    expect(line).toBe('blocked UA region ' + JSON.stringify('x"\u0001\t y\\'));
    expect(line).not.toMatch(/[\u0000-\u001f]/);
  });
  it("cuts a long value", () => {
    const line = logOf({ [HEADER]: "UA", [regionHeader]: "A".repeat(500) }) ?? "";
    expect(line.length).toBeLessThan(100);
  });
  it("is absent for other countries, and for allowed UA requests", () => {
    expect(logOf({ [HEADER]: "US", [regionHeader]: "43" })).toBeUndefined();
    expect(logOf({ [HEADER]: "DE" })).toBeUndefined();
    expect(logOf({ [HEADER]: "UA", [regionHeader]: "30" })).toBeUndefined();
  });
});
