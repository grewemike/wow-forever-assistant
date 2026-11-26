import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "WoW: Forever Assistant",
  description: "Accurate, tool-verified WoW: Forever chat assistant",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
