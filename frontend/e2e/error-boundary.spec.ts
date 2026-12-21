import { test, expect } from '@playwright/test';

// Runs against the dev server, where `?simulate-error=` makes a component
// throw during render (see src/components/DevErrorTrigger.tsx).
test.describe('Error boundaries (#1613)', () => {
  test('an app-level crash shows a friendly message instead of a blank page', async ({ page }) => {
    const logged: string[] = [];
    page.on('console', (m) => m.type() === 'error' && logged.push(m.text()));

    await page.goto('/?simulate-error=app');
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('Something went wrong');
    await expect(alert).not.toContainText('Simulated app render error');
    await expect(page.getByRole('button', { name: 'Reload the page' })).toBeVisible();
    expect(logged.some((t) => t.includes('[ErrorBoundary]'))).toBe(true);

    // Recovering: leaving the broken state shows the app again.
    await page.goto('/');
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('a page-level crash is contained to that page', async ({ page }) => {
    await page.goto('/?simulate-error=feature');
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('Feature Unavailable');
    await expect(alert).toContainText('Something went wrong while showing');
    await expect(alert.getByRole('button', { name: 'Reload the page' })).toBeVisible();
    // Only the page's boundary tripped; the app-level fallback did not take over.
    await expect(page.getByText('An unexpected error occurred')).toHaveCount(0);
  });
});
