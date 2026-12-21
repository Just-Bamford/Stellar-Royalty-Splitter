import { test, expect, type Route } from '@playwright/test';

// The account API is mocked at the network layer, so the spec checks the UI
// flow and the storage cleanup. The 24-hour window and password checks are
// enforced by the backend tests in backend/tests/account-deletion.test.js.

const PASSWORD = 'correct horse battery';

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

test.describe('Account deletion (#1634)', () => {
  // The offline-mode service worker answers API calls itself, which would bypass
  // page.route mocks. Block it so the mocked responses are what the app sees.
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('srs_help_seen', '1');
      localStorage.setItem('srs_onboarding_completed', 'true');
      localStorage.setItem('srs_currentPage', 'settings');
      localStorage.setItem('srs_notification_history', '[{"id":"x"}]');
    });
  });

  test('export, request with password, confirm, and local data is cleared', async ({ page }) => {
    let deletionRequested = false;

    await page.route((url) => url.pathname === '/api/v1/accounts/me/export', (route) =>
      json(route, 200, {
        exportedAt: new Date().toISOString(),
        account: { id: 1, walletAddress: null, role: 'collaborator' },
        paymentPreference: null,
        emailDigestSubscription: null,
      }),
    );

    await page.route((url) => url.pathname === '/api/v1/accounts/me', (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      const body = route.request().postDataJSON() as { password?: string };
      if (body.password !== PASSWORD) {
        return json(route, 403, {
          status: 403,
          code: 'invalid_password',
          message: 'Password is incorrect',
          error: 'Password is incorrect',
        });
      }
      deletionRequested = true;
      return json(route, 202, {
        requestId: 1,
        status: 'pending',
        requestedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        confirmWith: 'POST /api/v1/accounts/me/deletion/confirm',
      });
    });

    await page.route((url) => url.pathname === '/api/v1/accounts/me/deletion/confirm', (route) => {
      if (!deletionRequested) {
        return json(route, 409, {
          status: 409,
          code: 'no_pending_deletion',
          message: 'No deletion request is pending',
          error: 'No deletion request is pending',
        });
      }
      return json(route, 200, {
        status: 'deleted',
        requestId: 1,
        deletedAt: new Date().toISOString(),
        auditTimestamp: new Date().toISOString(),
      });
    });

    await page.goto('/');

    const section = page.getByRole('heading', { name: 'Delete account' });
    await section.scrollIntoViewIfNeeded();

    // The request button stays disabled until an API key and password are entered.
    await page.getByLabel('API key').fill('test-key');
    const requestButton = page.getByRole('button', { name: 'Request account deletion' });
    await expect(requestButton).toBeDisabled();

    // A wrong password is rejected by the server and nothing is cleared.
    await page.getByLabel('Password', { exact: true }).fill('wrong password here');
    await requestButton.click();
    await expect(page.getByRole('alert')).toContainText('Password is incorrect');
    expect(await page.evaluate(() => localStorage.getItem('srs_notification_history'))).not.toBeNull();

    // The correct password opens the 24-hour window.
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await requestButton.click();
    await expect(page.getByText(/Confirm before/)).toBeVisible();

    // Confirming deletes the account and clears what the app stored in this browser.
    await page.getByLabel('Password to confirm').fill(PASSWORD);
    await page.getByRole('button', { name: 'Confirm permanent deletion' }).click();
    await expect(page.getByText(/everything this app stored in this browser was cleared/)).toBeVisible();
    expect(await page.evaluate(() => localStorage.length)).toBe(0);
  });
});
