import { test, expect } from "@playwright/test";

test.use({ serviceWorkers: "block" });

test.describe("Keyboard navigation", () => {
  test("help modal traps focus and closes with Escape", async ({ page }) => {
    await page.goto("/");

    const dialog = page.getByRole("dialog", {
      name: "Stellar Royalty Splitter",
    });
    await expect(dialog).toBeVisible();
    await expect(dialog).toBeFocused();

    const closeButton = dialog.getByRole("button", { name: "Close modal" });
    const gotItButton = dialog.getByRole("button", { name: "Got it" });

    await page.keyboard.press("Tab");
    await expect(closeButton).toBeFocused();
    await expect
      .poll(() =>
        closeButton.evaluate(
          (element) => getComputedStyle(element).outlineStyle,
        ),
      )
      .not.toBe("none");

    await page.keyboard.press("Shift+Tab");
    await expect(gotItButton).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(closeButton).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
  });

  test("export menu opens and navigates with the keyboard", async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("srs_help_seen", "1");
      window.localStorage.setItem(
        "lastContractId",
        `C${"A".repeat(55)}`,
      );
      window.localStorage.setItem("srs_currentPage", "earnings-dashboard");
    });

    await page.route("**/api/**", (route) => {
      const pathname = new URL(route.request().url()).pathname;
      let body: unknown;

      if (pathname.includes("/analytics/")) {
        body = {
          success: true,
          data: {
            totalDistributed: 1000,
            totalTransactions: 10,
            averagePayout: 100,
            primaryRoyaltiesTotal: 600,
            secondaryRoyaltiesTotal: 400,
            topEarners: [],
            distributionTrends: [],
          },
        };
      } else if (pathname.includes("/collaborators/")) {
        body = [];
      } else if (pathname.includes("/secondary-royalty/stats/")) {
        body = {
          totalRoyaltiesGenerated: 400,
          totalSales: 10,
          averageRoyalty: 40,
        };
      } else if (pathname.includes("/history/")) {
        body = { data: [] };
      } else if (pathname.includes("/secondary-royalty/sales/")) {
        body = { sales: [], total: 0 };
      } else if (pathname.includes("/contract/status/")) {
        body = { initialized: true };
      } else if (pathname.includes("/secondary-royalty/rate/")) {
        body = { royaltyRate: 500 };
      } else {
        body = { success: true, data: [] };
      }

      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });

    await page.goto("/");

    const trigger = page.getByRole("button", { name: /^⬇️ Export$/ });
    await expect(trigger).toBeVisible();
    await trigger.focus();
    await page.keyboard.press("ArrowDown");

    const pdfItem = page.getByRole("menuitem", { name: "Export as PDF" });
    const csvItem = page.getByRole("menuitem", { name: "Export as CSV" });
    await expect(pdfItem).toBeFocused();

    await page.keyboard.press("ArrowDown");
    await expect(csvItem).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(pdfItem).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(pdfItem).not.toBeVisible();

    await page.keyboard.press("Enter");
    await expect(pdfItem).toBeVisible();
    await page.keyboard.press("Escape");
  });
});
