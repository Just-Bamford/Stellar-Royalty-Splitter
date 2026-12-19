import { test, expect } from "@playwright/test";

test.use({
  viewport: { width: 375, height: 667 },
  isMobile: true,
  hasTouch: true,
});

test("mobile transaction page exposes accessible controls without page overflow", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("srs_help_seen", "1");
    localStorage.setItem("srs_onboarding_completed", "true");
    localStorage.setItem("srs_currentPage", "transactions");
    localStorage.setItem("lastContractId", "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  });

  await page.route("**/api/**", async (route) => {
    const url = route.request().url();
    if (url.includes("history")) {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: [{
            id: "tx-1",
            type: "distribute",
            initiatorAddress: `G${"A".repeat(55)}`,
            requestedAmount: "10000000",
            txHash: "a".repeat(64),
            status: "confirmed",
            timestamp: "2026-01-01T12:00:00Z",
          }],
          pagination: { total: 1, limit: 10, offset: 0 },
        }),
      });
      return;
    }
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: [] }),
    });
  });
  await page.route("**/api/**/history/**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: [{
          id: "tx-1",
          type: "distribute",
          initiatorAddress: `G${"A".repeat(55)}`,
          requestedAmount: "10000000",
          txHash: "a".repeat(64),
          status: "confirmed",
          timestamp: "2026-01-01T12:00:00Z",
        }],
        pagination: { total: 1, limit: 10, offset: 0 },
      }),
    });
  });

  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Transaction History" })).toBeVisible();
  const noHorizontalScroll = await page.evaluate(
    () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
  );
  expect(noHorizontalScroll).toBe(true);

  const filterButton = page.getByRole("button", { name: "Filters" });
  await filterButton.tap();
  await expect(page.getByRole("dialog", { name: "Filter transactions" })).toBeVisible();

  const filterBox = await page
    .getByRole("button", { name: "Apply filters" })
    .boundingBox();
  expect(filterBox?.height ?? 0).toBeGreaterThanOrEqual(48);

  await page.getByRole("button", { name: "Close filters" }).tap();
  await expect(page.getByRole("dialog", { name: "Filter transactions" })).toBeHidden();
});
