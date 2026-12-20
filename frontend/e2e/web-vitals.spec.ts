import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";

// Same budgets the app rates real users against (src/lib/performance.ts).
const PERFORMANCE_BUDGETS = JSON.parse(
  readFileSync(path.join(process.cwd(), "src/lib/performance-budget.json"), "utf8")
) as Record<string, { ciMax: number }>;

/**
 * Performance budget (#1609). Loads the production build, reads the metrics
 * the app's own monitor collected (window.__SRS_PERF__) and fails when Core
 * Web Vitals exceed the CI budgets: LCP <= 3 s, FID <= 100 ms, CLS <= 0.1 and
 * page load <= 5 s. Metrics are attached to the report for tracking over time.
 */

// The offline service worker would take over fetches and bypass page.route
// stubs; this spec stubs the network directly instead.
test.use({ serviceWorkers: "block" });

type Snapshot = {
  metrics: Partial<Record<string, { value: number; rating: string }>>;
  slowRenders: { component: string; duration: number }[];
};

async function stubBackend(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("srs_help_seen", "1");
    window.localStorage.setItem("srs_onboarding_completed", "true");
  });
  // Keep the run independent of a backend: answer every API call quickly.
  await page.route("**/api/v1/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: [] }) })
  );
}

async function readSnapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => (window as unknown as { __SRS_PERF__?: Snapshot }).__SRS_PERF__ ?? { metrics: {}, slowRenders: [] });
}

const value = (snapshot: Snapshot, name: string) => snapshot.metrics[name]?.value;

/** Waits until the monitor has published the given metrics. */
async function waitForMetrics(page: Page, names: string[]) {
  await expect
    .poll(async () => {
      const snapshot = await readSnapshot(page);
      return names.filter((name) => value(snapshot, name) === undefined);
    }, { timeout: 15_000 })
    .toEqual([]);
}

test("Core Web Vitals stay within the performance budget", async ({ page }, testInfo) => {
  await stubBackend(page);
  await page.goto("/", { waitUntil: "load" });

  // Browsers stop reporting LCP after the first input, so let it settle first.
  await waitForMetrics(page, ["LCP", "CLS", "PAGE_LOAD"]);

  // A real first input so FID is measured.
  await page.mouse.click(5, 5);
  await waitForMetrics(page, ["FID"]);

  const snapshot = await readSnapshot(page);
  const summary = Object.fromEntries(
    Object.entries(snapshot.metrics).map(([name, metric]) => [name, { value: metric?.value, rating: metric?.rating }])
  );
  console.log("[perf] measured", JSON.stringify(summary));
  await testInfo.attach("web-vitals.json", {
    body: JSON.stringify({ metrics: summary, slowRenders: snapshot.slowRenders }, null, 2),
    contentType: "application/json",
  });

  expect(value(snapshot, "LCP")!, "LCP (ms)").toBeLessThanOrEqual(PERFORMANCE_BUDGETS.LCP.ciMax);
  expect(value(snapshot, "FID")!, "FID (ms)").toBeLessThanOrEqual(PERFORMANCE_BUDGETS.FID.ciMax);
  expect(value(snapshot, "CLS")!, "CLS").toBeLessThanOrEqual(PERFORMANCE_BUDGETS.CLS.ciMax);
  expect(value(snapshot, "PAGE_LOAD")!, "page load (ms)").toBeLessThanOrEqual(PERFORMANCE_BUDGETS.PAGE_LOAD.ciMax);
});

test("metrics are beaconed to the monitoring endpoint when the page is hidden", async ({ page }) => {
  await stubBackend(page);
  // Beacons are opt-in: enable tracking the way the Preferences screen does.
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "userPreferences",
      JSON.stringify({ dataPrivacy: { allowTracking: true, shareDataWithPartners: false } })
    );
  });
  // Playwright does not surface navigator.sendBeacon traffic as page
  // requests, so record each call (URL + JSON body) and pass it through.
  await page.addInitScript(() => {
    const calls: { url: string; body: string }[] = [];
    (window as unknown as { __beacons: typeof calls }).__beacons = calls;
    const original = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url, data) => {
      if (data instanceof Blob) {
        void data.text().then((body) => calls.push({ url: String(url), body }));
      } else {
        calls.push({ url: String(url), body: String(data ?? "") });
      }
      return original(url, data);
    };
  });
  const beacons = async () =>
    (await page.evaluate(() => (window as unknown as { __beacons: { url: string; body: string }[] }).__beacons))
      .filter((call) => call.url.endsWith("/api/v1/metrics/web-vitals"))
      .map((call) => JSON.parse(call.body) as { metrics: { name: string }[] });

  await page.goto("/", { waitUntil: "load" });
  await waitForMetrics(page, ["LCP"]);
  await page.mouse.click(5, 5);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await expect.poll(async () => (await beacons()).length, { timeout: 10_000 }).toBeGreaterThan(0);
  const names = (await beacons()).flatMap((body) => body.metrics.map((m) => m.name));
  expect(names).toEqual(expect.arrayContaining(["LCP", "CLS"]));
});
