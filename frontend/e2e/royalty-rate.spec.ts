import { test, expect } from "@playwright/test";

test.describe("Royalty rate editor", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("shows validation and disables submit for invalid rates", async ({ page }) => {
    await page.getByRole("link", { name: /secondary/i }).click();

    const input = page.getByLabel(/royalty rate/i);
    await input.fill("150");

    await expect(
      page.getByText("Rate must be between 0 and 100%"),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Set Royalty Rate" }),
    ).toBeDisabled();
  });

  test("accepts a valid percentage", async ({ page }) => {
    await page.getByRole("link", { name: /secondary/i }).click();

    const input = page.getByLabel(/royalty rate/i);
    await input.fill("12.5");

    await expect(
      page.getByRole("button", { name: "Set Royalty Rate" }),
    ).toBeEnabled();
  });
});
