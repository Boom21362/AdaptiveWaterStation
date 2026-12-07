import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AuthProvider } from "@/app/providers";
import "./globals.css";

export const metadata: Metadata = {
  title: "AWS · Adaptive Water Station",
  description: "Fleet dashboard for Adaptive water stations",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <html lang="en"><body><AuthProvider>{children}</AuthProvider></body></html>;
}
