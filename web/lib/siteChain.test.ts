import { describe, expect, it } from "vitest";
import forkFile from "../../config/tutela.json";
import mainnetFile from "../../config/tutela.mainnet.json";
import { SITE_CHAIN_ID } from "./siteChain";

describe("the site's chain", () => {
  it("is Base, and the fork config names the same chain id", () => {
    expect(SITE_CHAIN_ID).toBe(8453);
    expect(forkFile.chainId).toBe(mainnetFile.chainId);
  });
});
