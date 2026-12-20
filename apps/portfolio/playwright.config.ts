import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://localhost:3812";
const normalNetwork = process.env.LIVEIDE_PORTFOLIO_NORMAL_NETWORK === "1";

export default defineConfig({
  testDir: "./e2e",
  outputDir: "../../test-results/portfolio",
  workers: 1,
  retries: 0,
  timeout: 60_000,
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    ...(normalNetwork && { channel: "chromium", launchOptions: { chromiumSandbox: true } }),
  },
  webServer: {
    command: "npm run start -- --hostname localhost --port 3812",
    url: baseURL,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { NEXT_TELEMETRY_DISABLED: "1" },
  },
});
