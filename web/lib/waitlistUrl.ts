/** The only form of waitlist link: https, the host tally.so, the path /r/ and an id of letters and digits. No port, user info, query or fragment. */
const TALLY_LINK = /^https:\/\/tally\.so\/r\/[A-Za-z0-9]+$/;

/**
 * Checks the `waitlistUrl` value of one config file. Empty or missing gives "" and the section is not shown.
 * Anything that is not the allowed form throws, so the server stops at start. The message never repeats the value.
 */
export function parseWaitlistUrl(raw: unknown, file: string): string {
  if (raw === undefined || raw === "") return "";
  if (typeof raw !== "string" || !TALLY_LINK.test(raw)) {
    throw new Error(`${file} has a waitlistUrl that is not allowed; it must look like https://tally.so/r/<id> with letters and digits, or be empty`);
  }
  return raw;
}
