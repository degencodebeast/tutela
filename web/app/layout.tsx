import type { ReactNode } from "react";
import "./design.css";

export const metadata = { title: "Tutela", description: "A guard for USDC loans against tokenized stocks on Aave V4 on Base." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
