/** The writes a test itself sent to the fork (sends, anvil_ and evm_ calls), with the time of each. e2e/capture.ts keeps them when a test fails. */
export const rpcLog: Array<{ at: string; method: string; hash?: string; error?: string }> = [];
export const isWrite = /^(eth_send|anvil_|evm_)/;
