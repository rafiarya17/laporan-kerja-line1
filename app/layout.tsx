import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "LKH Berlindo", description: "Laporan Harian Kerja Berlindo", manifest: "/berlindo.webmanifest", icons: {apple: "/berlindo-180.png"}, robots: { index: false, follow: false } };
export default function RootLayout({children}: {children: React.ReactNode}) { return <html lang="id"><body>{children}</body></html>; }
