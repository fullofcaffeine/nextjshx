import type { Metadata, Viewport } from "next";

import "./globals.css";
import "./commerce.css";

export const metadata: Metadata = {
  title: "Common Ground — Grow beautifully indoors",
  description:
    "Modular indoor growing systems and durable seed tools, authored as a TypeScript/Next.js commerce showcase.",
};

export const viewport: Viewport = {
  themeColor: "#f4f3cf",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
