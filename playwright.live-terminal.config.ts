import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

const [devServer] = Array.isArray(base.webServer) ? base.webServer : [base.webServer];
if (!devServer) throw new Error("The local mock development server configuration is missing.");
const origin = "http://localhost:3000";

export default defineConfig({
  ...base,
  testMatch: "live-terminal.spec.ts",
  retries: 0,
  reporter: "list",
  projects: [{
    name: "live-terminal-chrome",
    use: { browserName: "chromium", channel: "chrome", viewport: { width: 1680, height: 960 } },
  }],
  use: { ...base.use, baseURL: origin, trace: "off", video: "off", screenshot: "off" },
  webServer: {
    ...devServer,
    command: "npm run dev -- --webpack --hostname localhost --port 3000",
    url: origin + "/auth/sign-in",
    timeout: 150_000,
    env: {
      ...devServer.env,
      AUTH_URL: origin,
      NEXTAUTH_URL: origin,
      DATABASE_URL: "mongodb://127.0.0.1:27151/liveide-live-terminal-unused",
      AUTH_GOOGLE_ID: "",
      AUTH_GOOGLE_SECRET: "",
      AUTH_GITHUB_ID: "",
      AUTH_GITHUB_SECRET: "",
    },
  },
});
