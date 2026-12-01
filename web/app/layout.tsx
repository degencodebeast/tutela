import type { ReactNode } from "react";

export const metadata = { title: "Tutela", description: "A guard for USDC loans against tokenized stocks on Aave V4 on Base." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", maxWidth: 720, margin: "2rem auto", padding: "0 16px" }}>
        {children}
      </body>
    </html>
  );
}
