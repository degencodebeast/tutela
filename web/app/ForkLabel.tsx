import { readSharedConfig } from "@/lib/sharedConfig";

/** The visible label on every screen that shows fork data. */
export async function ForkLabel() {
  const config = await readSharedConfig();
  if (config.mode !== "fork") return null;
  return (
    <p role="note" style={{ background: "#fff3cd", color: "#5c4400", padding: "0.5rem 0.75rem", borderRadius: 4 }}>
      {config.forkLabel}
    </p>
  );
}
