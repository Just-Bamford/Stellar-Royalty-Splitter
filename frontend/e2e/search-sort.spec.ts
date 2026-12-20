import { test, expect } from "@playwright/test";

test.describe("Search and sort", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
  });

  test("sorting remains active while search filters change", async ({ page }) => {
    await page.getByRole("link", { name: /collaborator/i }).click();

    const sortBy = page.getByLabel("Sort by");
    await sortBy.selectOption("address");
    await page.getByLabel(/Sort direction/i).click();

    await page.getByLabel("Search collaborators").fill("G");
    await expect(page.getByLabel("Sort by")).toHaveValue("address");
    await expect(page.getByLabel(/Sort direction/i)).toHaveAttribute(
      "aria-label",
      "Sort direction: ascending",
    );
  });
});
