import { defineConfig, devices } from "@playwright/test";

/**
 * Performance budget run (#1609): Core Web Vitals measured against the
 * production build served by `vite preview`, not the dev server, so the
 * numbers reflect what users download. Run with `npm run test:perf` after
 * `npm run build`.
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: /web-vitals\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["json", { outputFile: "perf-results/report.json" }]] : "list",
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run preview -- --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
