import mainnetFile from "../../config/tutela.mainnet.json";

/** The one chain of the site: Base. The fork keeps Base's chain id, so a fork build uses the same number. */
export const SITE_CHAIN_ID: number = mainnetFile.chainId;
