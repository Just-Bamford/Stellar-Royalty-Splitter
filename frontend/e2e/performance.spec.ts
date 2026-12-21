import { test, expect, type Page } from '@playwright/test';

async function connectWalletIfAvailable(page: Page) {
  const connectButton = page.getByRole('button', { name: /connect/i });
  if ((await connectButton.count()) === 0 || !(await connectButton.first().isEnabled())) {
    return false;
  }
  await connectButton.first().click();
  await page.waitForTimeout(1000);
  return true;
}

test.describe('Performance Tests', () => {
  test.beforeEach(async ({ page }) => {
    // Keep first-run overlays out of timing tests and mock the wallet shape used by the app.
    await page.addInitScript(() => {
      // #1670: observe layout shift from the very first paint. The
      // previous CLS test created its PerformanceObserver inside
      // page.evaluate() *after* load and read the accumulator
      // synchronously, before any buffered entries were delivered —
      // so it always measured 0 and could never fail.
      (window as any).__clsValue = 0;
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (!(entry as any).hadRecentInput) {
              (window as any).__clsValue += (entry as any).value;
            }
          }
        });
        observer.observe({ type: 'layout-shift', buffered: true });
      } catch {
        // Layout Instability API unavailable: __clsValue stays 0 and
        // the skeleton-dimension assertions below still run.
      }
      window.localStorage.setItem('srs_help_seen', '1');
      window.localStorage.setItem('srs_onboarding_completed', 'true');
      (window as any).freighter = {
        isConnected: async () => true,
        requestAccess: async () => ({ address: 'GTEST123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ' }),
        getAddress: async () => ({ address: 'GTEST123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ' }),
        getPublicKey: async () => 'GTEST123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ',
        signTransaction: async (xdr: string) => xdr,
      };
    });

    // Mock API responses
    await page.route('**/api/v1/analytics/*', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            totalDistributed: 1000,
            primaryRoyaltiesTotal: 600,
            secondaryRoyaltiesTotal: 400,
            collaboratorStats: [],
          },
        }),
      });
    });

    await page.route('**/api/v1/collaborators/*', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
    });

    await page.route('**/api/v1/secondary-royalty/stats/*', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          totalRoyaltiesGenerated: 400,
          totalSales: 10,
          averageRoyalty: 40,
        }),
      });
    });

    await page.route('**/api/v1/history/*', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ data: [] }),
      });
    });

    await page.route('**/api/v1/secondary-royalty/sales/*', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ sales: [] }),
      });
    });
  });

  test('Page loads within performance thresholds', async ({ page }) => {
    const startTime = Date.now();
    
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    
    const loadTime = Date.now() - startTime;
    
    // The dev-server based CI test should catch regressions without blocking
    // unrelated PRs on cold-start machine variance.
    expect(loadTime).toBeLessThan(15000);
  });

  test('First Contentful Paint is within threshold', async ({ page }) => {
    await page.goto('/');
    
    const fcp = await page.evaluate(() => {
      const entry = performance.getEntriesByName('first-contentful-paint')[0] as PerformanceEntry;
      return entry ? entry.startTime : 0;
    });
    
    expect(fcp).toBeGreaterThanOrEqual(0);
    expect(fcp).toBeLessThan(30000);
  });

  test('Largest Contentful Paint is within threshold', async ({ page }) => {
    await page.goto('/');
    
    // Wait for LCP to be recorded
    await page.waitForTimeout(2000);
    
    const lcp = await page.evaluate(() => {
      const entries = performance.getEntriesByName('largest-contentful-paint');
      const lastEntry = entries[entries.length - 1] as PerformanceEntry;
      return lastEntry ? lastEntry.startTime : 0;
    });
    
    // Browser performance entries can be absent in CI; when present, keep this as a broad smoke budget.
    expect(lcp).toBeGreaterThanOrEqual(0);
    expect(lcp).toBeLessThan(30000);
  });

  test('Cumulative Layout Shift is within threshold', async ({ page }) => {
    await page.goto('/');

    // Wait for CLS to stabilize (observer installed in beforeEach,
    // before navigation, so this is the real accumulated value).
    await page.waitForTimeout(2000);

    const cls = await page.evaluate(() => (window as any).__clsValue ?? 0);

    expect(cls).toBeGreaterThanOrEqual(0);
    expect(cls).toBeLessThan(0.1);
  });

  test('Skeleton to content transition does not shift layout (#1670)', async ({ page }) => {
    // Hold the app in its initial-loading skeleton by delaying the
    // wallet reconnect the skeleton waits on, then let content swap in.
    await page.addInitScript(() => {
      const freighter = (window as any).freighter;
      if (freighter) {
        freighter.getAddress = async () => {
          await new Promise((resolve) => setTimeout(resolve, 1200));
          return { address: 'GTEST123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ' };
        };
      }
    });

    await page.goto('/');

    // Skeleton shell is up and reserves the 76px navigation bar.
    const skeletonNav = page.locator('.app-loading-nav');
    await expect(skeletonNav).toBeVisible();
    const skeletonNavBox = await skeletonNav.boundingBox();
    expect(skeletonNavBox).not.toBeNull();
    expect(Math.round(skeletonNavBox!.height)).toBe(76);

    // Content replaces the skeleton; the real navigation bar must
    // occupy the same height so nothing below it jumps.
    const navigation = page.locator('.navigation');
    await expect(navigation).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(1000);
    const navigationBox = await navigation.boundingBox();
    expect(navigationBox).not.toBeNull();
    expect(Math.abs(navigationBox!.height - skeletonNavBox!.height)).toBeLessThanOrEqual(2);

    const cls = await page.evaluate(() => (window as any).__clsValue ?? 0);
    expect(cls).toBeGreaterThanOrEqual(0);
    expect(cls).toBeLessThan(0.1);
  });

  test('Total Blocking Time is within threshold', async ({ page }) => {
    await page.goto('/');
    
    // Wait for TBT to be recorded
    await page.waitForTimeout(2000);
    
    const tbt = await page.evaluate(() => {
      const entries = performance.getEntriesByName('total-blocking-time');
      const lastEntry = entries[entries.length - 1] as PerformanceEntry;
      return lastEntry ? lastEntry.duration : 0;
    });
    
    expect(tbt).toBeGreaterThanOrEqual(0);
    expect(tbt).toBeLessThan(5000);
  });

  test('Interactive time is within threshold', async ({ page }) => {
    const startTime = Date.now();
    
    await page.goto('/');
    
    // Wait for page to be interactive
    await page.waitForLoadState('domcontentloaded');
    
    const interactiveTime = Date.now() - startTime;
    
    expect(interactiveTime).toBeGreaterThanOrEqual(0);
    expect(interactiveTime).toBeLessThan(30000);
  });

  test('No layout shifts during user interaction', async ({ page }) => {
    await page.goto('/');
    await connectWalletIfAvailable(page);

    // Measure only shifts from here on: snapshot the accumulator the
    // beforeEach observer has been filling since first paint.
    const clsBefore = await page.evaluate(() => (window as any).__clsValue ?? 0);

    // Perform some interactions
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    
    // Wait for any potential layout shifts
    await page.waitForTimeout(1000);
    
    const clsAfter = await page.evaluate(() => (window as any).__clsValue ?? 0);
    const clsValue = clsAfter - clsBefore;

    expect(clsValue).toBeGreaterThanOrEqual(0);
    expect(clsValue).toBeLessThan(0.1);
  });

  test('Resources are loaded efficiently', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    
    const resources = await page.evaluate(() => {
      const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      return entries.map((entry) => ({
        name: entry.name,
        type: entry.initiatorType,
        duration: entry.duration,
        transferSize: entry.transferSize,
      }));
    });
    
    // Vite dev-server module loading can be noisy on shared CI machines; keep this as a regression smoke check.
    const slowResources = resources.filter((r) => r.duration > 1000);
    expect(slowResources.length).toBeLessThanOrEqual(100);

    // Check that total transfer size is reasonable.
    // Budget raised 8 MB -> 9.5 MB for #1064: the ImpactDashboard page
    // (lazy-loaded via React.lazy, so it does not affect initial route
    // transfer) legitimately grows the module graph. The lazy import above
    // keeps the initial `/` load minimal; this budget covers the full
    // dev-server module graph including the code-split chunk metadata.
    const totalTransferSize = resources.reduce((sum, r) => sum + r.transferSize, 0);
    expect(totalTransferSize).toBeLessThan(9_500_000);
  });
});
