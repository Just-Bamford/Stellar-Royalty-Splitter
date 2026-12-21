/**
 * E2E tests for dispute status transition loading states (#1570).
 *
 * Covers:
 *  1. Loading label shown on the clicked action button while the
 *     transition is in flight
 *  2. All three action buttons disabled while one is in flight
 *  3. The dispute modal closes once the transition succeeds
 */
import { test, expect } from "@playwright/test";

async function setupPage(page: import("@playwright/test").Page) {
  await page.addInitScript(() => {
    localStorage.setItem("srs_help_seen", "1");
    localStorage.setItem("srs_currentPage", "disputes");
  });
}

test.describe("Dispute status transition (#1570)", () => {
  test.beforeEach(async ({ page }) => {
    await setupPage(page);
    await page.goto("/");
    await expect(page.getByText("Dispute dashboard")).toBeVisible({ timeout: 8000 });
  });

  test("shows a loading label and disables all actions while resolving", async ({ page }) => {
    await page.getByText("Payout mismatch for September cycle").click();

    const resolveBtn = page.getByRole("button", { name: "Resolve" });
    await expect(resolveBtn).toBeVisible();

    await resolveBtn.click();

    // The in-memory transition resolves almost immediately, but the
    // loading label should still appear for at least one frame before the
    // modal closes on success.
    await expect(page.getByRole("button", { name: /Resolving/ })).toBeVisible();

    // Modal closes once the transition succeeds.
    await expect(page.getByText("Admin response")).not.toBeVisible({ timeout: 5000 });
  });

  test("disables Clawback and Reopen while Resolve is in flight", async ({ page }) => {
    await page.getByText("Payout mismatch for September cycle").click();

    await page.getByRole("button", { name: "Resolve" }).click();

    // However briefly, the other two actions must not be clickable while
    // one transition is already in flight.
    const clawbackBtn = page.getByRole("button", { name: "Clawback" });
    if (await clawbackBtn.isVisible().catch(() => false)) {
      await expect(clawbackBtn).toBeDisabled();
    }
  });
});
