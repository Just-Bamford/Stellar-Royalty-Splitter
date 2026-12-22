import { expect, test } from "@playwright/test";

// #1627: the onboarding tooltip must stay fully inside the viewport on small
// screens and desktop, never cutting off an edge.
const viewports = [
  { name: "mobile", width: 375, height: 667 },
  { name: "desktop", width: 1280, height: 800 },
];

for (const vp of viewports) {
  test(`onboarding tooltip stays on screen (${vp.name})`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.addInitScript(() => localStorage.removeItem("srs_onboarding_completed"));
    await page.goto("/");

    const tooltip = page.locator(".onboarding-tooltip");
    await expect(tooltip).toBeVisible();

    for (let step = 0; step < 3; step++) {
      const box = await tooltip.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width);
      expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height);
      const next = page.getByRole("button", { name: /next|finish/i });
      if (!(await next.isVisible())) break;
      await next.click();
      if (!(await tooltip.isVisible())) break;
    }
  });
}
