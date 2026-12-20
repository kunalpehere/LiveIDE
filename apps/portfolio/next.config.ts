import path from "node:path";
import type { NextConfig } from "next";
import { browserSecurityHeaders } from "../../lib/browser-security";

const config: NextConfig = {
  turbopack: { root: path.resolve(__dirname, "../..") },
  poweredByHeader: false,
  reactStrictMode: true,
  distDir: ".next",
  async headers() {
    return [{
      source: "/:path*",
      headers: browserSecurityHeaders(process.env.NODE_ENV === "production"),
    }];
  },
};

export default config;
