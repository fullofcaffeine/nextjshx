import type { Metadata, Viewport } from "next";
import Link from "next/link";

import "./globals.css";
import "./ledger.css";

export const metadata: Metadata = {
  title: "Field Ledger — TypeScript",
  description:
    "A server-rendered todo ledger authored in strict TypeScript and executed by Next.js.",
};

export const viewport: Viewport = {
  themeColor: "#f3eddf",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>
        <div className="shell">
          <header className="masthead">
            <Link className="brand" href="/">
              Field Ledger
            </Link>
            <span className="edition">TypeScript / action edition</span>
          </header>
          {children}
        </div>
      </body>
    </html>
  );
}
