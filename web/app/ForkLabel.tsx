import { readSharedConfig } from "@/lib/sharedConfig";

/** The visible label on every screen that shows fork data. */
export async function ForkLabel() {
  const config = await readSharedConfig();
  if (config.mode !== "fork") return null;
  return (
    <p role="note" className="t-fork">
      {config.forkLabel}
    </p>
  );
}
