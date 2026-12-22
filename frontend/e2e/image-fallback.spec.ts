import { test, expect } from "@playwright/test";

/**
 * E2E for #1631: when image URLs are blocked, the app shows a placeholder
 * with the alt text instead of broken image icons.
 *
 * The community leaderboard renders avatars from api.dicebear.com; this spec
 * blocks that host and checks the fallback appears.
 */
test.describe("image load failures (#1631)", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/api.dicebear.com/**", (route) => route.abort("failed"));
    await page.addInitScript(() => {
      localStorage.setItem("srs_currentPage", "forum");
    });
  });

  test("blocked avatars are replaced by placeholders with their alt text", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /Leaderboards/ }).click();

    const placeholders = page.getByTestId("safe-image-placeholder");
    await expect(placeholders.first()).toBeVisible();
    // The alt text (the username) is readable in place of the image.
    await expect(placeholders.first()).not.toHaveText("");

    // No broken <img> is left on the leaderboard.
    const broken = await page
      .locator(".community-container img, table img")
      .evaluateAll((imgs) =>
        (imgs as HTMLImageElement[]).filter((img) => img.complete && img.naturalWidth === 0).length,
      );
    expect(broken).toBe(0);
  });
});
