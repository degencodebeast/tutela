// The port of the page's dev server in tests. scripts/page-path.sh sets TUTELA_WEB_PORT to 3000 + N, where N is the
// fork port minus 8600 (the 8545 fork keeps 3000). The value is checked before any use, and the host is written here,
// so a value such as "1@example.com" can never change the host.
const WEB_PORT = /^30[0-9][0-9]$/;

export function webPort(value: string | undefined): number {
  if (value === undefined || value === "") return 3000;
  if (!WEB_PORT.test(value)) throw new Error("TUTELA_WEB_PORT must be unset or a number from 3000 to 3099");
  return Number(value);
}

export function webBaseUrl(value: string | undefined): string {
  return `http://127.0.0.1:${webPort(value)}`;
}
