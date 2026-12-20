import { test, expect, type Page } from "@playwright/test";

/**
 * E2E: truncated text is indicated and recoverable (#1611).
 *
 * Uses the Transactions page (mounted under the "transactions" nav entry)
 * with a mocked history API. The initiator address column uses
 * <TruncatedText mode="middle">.
 */

const WALLET = `G${"A".repeat(55)}`;
const CONTRACT = `C${"A".repeat(55)}`;
const INITIATOR = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";

// Requests made through the app's service worker bypass page.route mocks.
test.use({ serviceWorkers: "block" });

async function openTransactions(page: Page) {
  await page.addInitScript(
    ({ wallet, contract }) => {
      localStorage.setItem("srs_help_seen", "1");
      localStorage.setItem("srs_onboarding_completed", "true");
      localStorage.setItem("srs_currentPage", "transactions");
      localStorage.setItem("lastContractId", contract);
      (window as unknown as { freighter: unknown }).freighter = {
        getAddress: async () => ({ address: wallet }),
        requestAccess: async () => ({ address: wallet }),
        signTransaction: async (xdr: string) => xdr,
      };
    },
    { wallet: WALLET, contract: CONTRACT },
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/v1/history/"),
    (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: [
            {
              id: 1,
              contractId: CONTRACT,
              type: "distribute",
              initiatorAddress: INITIATOR,
              requestedAmount: "100",
              txHash: "b".repeat(64),
              status: "confirmed",
              timestamp: "2026-01-01T00:00:00.000Z",
            },
          ],
          pagination: { limit: 50, offset: 0, total: 1 },
        }),
      }),
  );
  await page.goto("/");
}

test.describe("Text truncation (#1611)", () => {
  test("shows an ellipsis and reveals the full address on hover", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openTransactions(page);

    const cell = page.getByTestId("tx-initiator");
    await expect(cell).toBeVisible();
    await expect(cell).toHaveAttribute("data-truncated", "true");
    await expect(cell.locator(".truncated-text__value")).toHaveText("GAAZI4…CCWN");

    const tooltip = cell.locator('[role="tooltip"]');
    await expect(tooltip).toBeHidden();
    await cell.hover();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText(`Initiator: ${INITIATOR}`);
  });

  test("keyboard users can reveal and dismiss the full value", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openTransactions(page);

    const cell = page.getByTestId("tx-initiator");
    const tooltip = cell.locator('[role="tooltip"]');
    await cell.focus();
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
  });

  test("truncates more on small screens and still exposes the full address", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await openTransactions(page);

    const cell = page.getByTestId("tx-initiator");
    await expect(cell.locator(".truncated-text__value")).toHaveText("GAAZ…CCWN");
    await expect(cell.locator(".truncated-text__sr")).toHaveText(`Initiator: ${INITIATOR}`);
  });
});
