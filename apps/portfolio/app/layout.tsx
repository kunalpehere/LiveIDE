import type { Metadata } from "next";
import { headers } from "next/headers";
import { ThemeProvider } from "@/components/providers/theme-providers";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

export const metadata: Metadata = {
  title: "LiveIDE — Interactive Portfolio Demo",
  description: "Edit and run a React TypeScript project in the browser with LiveIDE.",
};

export default async function PortfolioLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head><meta name="liveide-monitoring" content="local-only" /></head>
      <body className="bg-background font-sans antialiased">
        <ThemeProvider nonce={nonce} attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          {children}
          <Toaster />
        </ThemeProvider>
      </body>
    </html>
  );
}
