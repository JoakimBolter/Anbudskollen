import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Anbudskollen — fatta bättre anbudsbeslut",
  description: "Hitta nästa offentliga affär. Sök upphandlingar, analysera köparhistorik och se vilka leverantörer som har vunnit.",
  icons: { icon: "/favicon.svg" },
};
export default function RootLayout({children}: Readonly<{children: React.ReactNode}>) {
  return <html lang="sv"><body>{children}</body></html>;
}
