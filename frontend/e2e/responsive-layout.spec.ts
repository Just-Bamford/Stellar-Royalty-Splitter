import { expect, test } from '@playwright/test';

const viewportWidths = [320, 480, 768, 1024, 1920, 2560];

test.describe('Responsive layout safeguards', () => {
  test('keeps primary content visible without document-level horizontal overflow', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    for (const width of viewportWidths) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.locator('.app-sidebar')).toBeVisible();
      await expect(page.locator('.app-main')).toBeVisible();

      const dimensions = await page.evaluate(() => ({
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }));
      expect(
        dimensions.scrollWidth,
        `document should not overflow horizontally at ${width}px`,
      ).toBeLessThanOrEqual(dimensions.innerWidth);
    }
  });

  test('uses a two-column layout on tablet and desktop and stacks on mobile', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.app-main')).toBeVisible();

    for (const [width, expectedDisplay] of [
      [768, 'flex'],
      [1024, 'grid'],
      [1920, 'flex'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      const layout = await page.locator('.app-content').evaluate((element) => {
        const style = getComputedStyle(element);
        return { display: style.display, flexDirection: style.flexDirection };
      });
      expect(layout.display, `layout display at ${width}px`).toBe(expectedDisplay);
      if (width === 768) {
        expect(layout.flexDirection).toBe('column');
      }
      if (width === 1024) {
        expect(layout.display).toBe('grid');
      }
    }
  });
});
