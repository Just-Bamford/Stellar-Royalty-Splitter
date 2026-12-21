import { test, expect } from "@playwright/test";

// Date pickers on the transaction history filters (#1622).
test.describe("Date range pickers (#1622)", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/api/v1/history/*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true, data: [], pagination: { limit: 10, offset: 0, total: 0 } }),
      });
    });
    await page.goto("/?page=transactions");
    await page.getByRole("button", { name: /^Filters/ }).click();
  });

  test("uses native date inputs and accepts Feb 29 in a leap year", async ({ page }) => {
    const panel = page.getByRole("search", { name: "Filter transactions" });
    const from = panel.getByLabel("From");
    await expect(from).toHaveAttribute("type", "date");
    await from.fill("2024-02-29");
    await expect(from).toHaveValue("2024-02-29");
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Apply filters" })).toBeEnabled();
  });

  test("blocks an end date before the start date", async ({ page }) => {
    const panel = page.getByRole("search", { name: "Filter transactions" });
    await panel.getByLabel("From").fill("2025-01-01");
    await panel.getByLabel("To").fill("2024-12-31");
    await expect(panel.getByRole("alert")).toHaveText("End date must be on or after the start date.");
    await expect(page.getByRole("button", { name: "Apply filters" })).toBeDisabled();
  });

  test("Clear dates resets both fields", async ({ page }) => {
    const panel = page.getByRole("search", { name: "Filter transactions" });
    await panel.getByLabel("From").fill("2024-12-31");
    await panel.getByLabel("To").fill("2025-01-01");
    await panel.getByRole("button", { name: "Clear dates" }).click();
    await expect(panel.getByLabel("From")).toHaveValue("");
    await expect(panel.getByLabel("To")).toHaveValue("");
  });
});
