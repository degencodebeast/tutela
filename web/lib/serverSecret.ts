export type SecretEnv = Readonly<Record<string, string | undefined>>;

/**
 * The shared secret header for calls to the Go server. Server code only: the name and value come from
 * server-only environment values and never reach the browser. Throws when either is missing, so a call
 * never goes out without it.
 */
export function secretHeaders(env: SecretEnv): Record<string, string> {
  const name = env.TUTELA_SECRET_HEADER;
  const value = env.TUTELA_SECRET_VALUE;
  if (!name || !value) throw new Error("TUTELA_SECRET_HEADER and TUTELA_SECRET_VALUE must be set");
  return { [name]: value };
}
