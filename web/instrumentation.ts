// Runs once when the Next.js server starts. A bad TUTELA_CONFIG (empty, or outside the fixed list) stops
// the server here with a clear message, instead of failing on each request.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { checkConfigAtStart } = await import("./lib/startCheck");
  // TUTELA_TEST_WALLET is written into the build (next.config.ts env): this reads the build's value, not the server's.
  await checkConfigAtStart({ ...process.env, TUTELA_TEST_WALLET: process.env.TUTELA_TEST_WALLET }, (message) => {
    console.error(`start failed: ${message}`);
    process.exit(1);
  });
}
