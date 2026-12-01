import { describe, expect, it } from "vitest";
import { decideSite, EXEMPT_PATHS } from "./siteBlock";

const HEADER = "x-vercel-ip-country";
const onVercel = { VERCEL: "1" };

function decide(pathname: string, headers: Record<string, string>, env: Record<string, string>) {
  return decideSite({ pathname, headers: new Headers(headers), env, headerName: HEADER }).kind;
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
