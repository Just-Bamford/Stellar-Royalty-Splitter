import { test, expect } from '@playwright/test';

// Print-emulation checks for src/styles/print.css (#1637).
test.describe('Print styles', () => {
  test('hides navigation, sidebar and buttons when printing', async ({ page }) => {
    await page.goto('/');
    await page.emulateMedia({ media: 'print' });

    await expect(page.locator('nav.navigation')).toBeHidden();
    await expect(page.locator('.app-sidebar')).toBeHidden();
    await expect(page.locator('button:visible')).toHaveCount(0);
  });

  test('fits content to the page width without horizontal scroll', async ({ page }) => {
    await page.goto('/');
    await page.emulateMedia({ media: 'print' });

    const overflow = await page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth - root.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(0);

    const mainWidth = await page.locator('.app-main').evaluate(
      (el) => el.getBoundingClientRect().width,
    );
    const viewportWidth = await page.evaluate(() => window.innerWidth);
    expect(mainWidth).toBeGreaterThan(viewportWidth * 0.9);
  });

  test('uses black on white text with no background images', async ({ page }) => {
    await page.goto('/');
    await page.emulateMedia({ media: 'print' });

    const colours = await page.evaluate(() => {
      const style = getComputedStyle(document.body);
      return { color: style.color, background: style.backgroundColor, image: style.backgroundImage };
    });
    expect(colours.color).toBe('rgb(0, 0, 0)');
    expect(colours.background).toBe('rgb(255, 255, 255)');
    expect(colours.image).toBe('none');
  });

  test('sections avoid splitting across pages', async ({ page }) => {
    await page.goto('/');
    await page.emulateMedia({ media: 'print' });

    const inside = await page.evaluate(() => {
      const section = document.querySelector('section');
      if (!section) return null;
      return getComputedStyle(section).breakInside;
    });
    // Skipped when the current page renders no <section> element.
    if (inside !== null) {
      expect(['avoid', 'avoid-page']).toContain(inside);
    }
  });
});
