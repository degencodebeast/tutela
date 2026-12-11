import type { Metadata } from "next";
import type { ReactNode } from "react";
import { themeInitScript } from "@/lib/theme";
import "./design.css";
import { WalletRoot } from "./WalletRoot";

const TITLE = "Tutela";
const DESCRIPTION = "A guard for stock loans on Aave, on Base.";
const PREVIEW_ALT = "Tutela. A circuit breaker for your stock loan.";

export const metadata: Metadata = {
  metadataBase: new URL("https://usetutela.xyz"),
  title: TITLE,
  description: DESCRIPTION,
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "32x32" },
      { url: "/favicon.svg", type: "image/svg+xml" },
    ],
    apple: { url: "/apple-touch-icon-180.png", sizes: "180x180" },
  },
  openGraph: { type: "website", siteName: TITLE, title: TITLE, description: DESCRIPTION, url: "/", images: [{ url: "/og.png", width: 1200, height: 630, alt: PREVIEW_ALT }] },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: [{ url: "/og.png", alt: PREVIEW_ALT }] },
};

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
