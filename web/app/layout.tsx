import type { ReactNode } from "react";
import { themeInitScript } from "@/lib/theme";
import "./design.css";
import { WalletRoot } from "./WalletRoot";

export const metadata = { title: "Tutela", description: "A guard for USDC loans against tokenized stocks on Aave V4 on Base." };

export default function RootLayout({ children }: { children: ReactNode }) {
  // The inline script sets data-theme before the first paint, so the html attribute can differ from the server markup.
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>
        {children}
        <WalletRoot />
      </body>
    </html>
  );
}
