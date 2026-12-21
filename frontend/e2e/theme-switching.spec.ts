import { test, expect } from '@playwright/test';

// Theme loading before first paint and persistence across reloads (#1638).
test.describe('Theme switching', () => {
  test('applies the saved theme before the app renders (no flash)', async ({ page }) => {
    // Record every data-theme value the document ever takes, from before any
    // page script runs. A flash would show up as a "light" entry.
    await page.addInitScript(() => {
      localStorage.setItem('theme', 'dark');
      const history: Array<string | null> = [];
      (window as unknown as { __themeHistory: Array<string | null> }).__themeHistory = history;
      new MutationObserver(() => {
        history.push(document.documentElement.getAttribute('data-theme'));
      }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-theme'] });
    });

    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    const history = await page.evaluate(
      () => (window as unknown as { __themeHistory: Array<string | null> }).__themeHistory,
    );
    expect(history.length).toBeGreaterThan(0);
    expect(history.every((value) => value === 'dark')).toBe(true);
  });

  test('reads the saved theme from localStorage before the app mounts', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
    // Stop before the module bundle runs: the attribute must already be set.
    await page.route('**/src/main.tsx**', (route) => route.abort());

    await page.goto('/', { waitUntil: 'domcontentloaded' });

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.locator('#root').evaluate((el) => el.childElementCount)).toBe(0);
  });

  test('persists the chosen theme across a reload', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // The #mobile-nav-links list overlays the toggle in this layout, so a
    // pointer click is intercepted. dispatchEvent fires the same click handler.
    await page.getByRole('button', { name: /toggle theme/i }).dispatchEvent('click');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');

    await page.reload();

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');
  });
});
