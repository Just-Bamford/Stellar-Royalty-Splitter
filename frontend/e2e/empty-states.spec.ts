import { test, expect, type Route } from "@playwright/test";

/**
 * E2E: search / filter empty states (#1605).
 *
 * Uses the Transactions page (mounted under the "transactions" nav entry in
 * App.tsx) with a mocked history API: one real transaction, and zero results
 * whenever a search term is sent. Verifies that a no-result search shows a
 * clear "No results found for '<query>'" message with next steps and a
 * working clear action, and that it is not confused with the loading state.
 */

const WALLET = `G${"A".repeat(55)}`;
const CONTRACT = `C${"A".repeat(55)}`;

const TX = {
  id: 1,
  contractId: CONTRACT,
  type: "distribute",
  initiatorAddress: WALLET,
  requestedAmount: "100",
  txHash: "a".repeat(64),
  status: "confirmed",
  timestamp: "2026-01-01T00:00:00.000Z",
};

async function fulfillHistory(route: Route) {
  const url = new URL(route.request().url());
  const search = url.searchParams.get("search");
  const data = search ? [] : [TX];
  await route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ success: true, data, pagination: { limit: 50, offset: 0, total: data.length } }),
  });
}

// Requests made through the app's service worker bypass page.route mocks.
test.use({ serviceWorkers: "block" });

test.describe("Search empty states (#1605)", () => {
  test.beforeEach(async ({ page }) => {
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
    // Predicate (not a glob) so URLs with a query string are matched too.
    await page.route((url) => url.pathname.startsWith("/api/v1/history/"), fulfillHistory);
  });

  test("a search with no matches shows a clear no-results message and recovers", async ({ page }) => {
    await page.goto("/");
    // The mocked transaction is listed before searching.
    await expect(page.locator(".transactions-table tbody tr")).toHaveCount(1);

    await page.getByRole("button", { name: /^Filters/ }).click();
    await page.getByLabel("Search by transaction ID or collaborator address").fill("zzz-no-match");

    const empty = page.getByTestId("history-empty-state");
    await expect(empty).toBeVisible();
    await expect(empty.getByRole("heading")).toHaveText('No results found for "zzz-no-match"');
    await expect(empty).toContainText("Try a different search");
    await expect(empty).toHaveAttribute("data-state", "empty");
    // Completed search, not a loading indicator.
    await expect(empty).not.toHaveAttribute("aria-busy", "true");

    await empty.getByRole("button", { name: "Clear search" }).click();
    await expect(empty).toBeHidden();
    await expect(page.locator(".transactions-table tbody tr")).toHaveCount(1);
  });

  test("clear-all-filters action is visible and resets the view", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: /^Filters/ }).click();
    await page.getByLabel("Search by transaction ID or collaborator address").fill("nothing-here");

    const clearAll = page.getByTestId("history-empty-state").getByRole("button", { name: "Clear all filters" });
    await expect(clearAll).toBeVisible();
    await clearAll.click();
    await expect(page.getByTestId("history-empty-state")).toBeHidden();
    await expect(page.locator(".transactions-table tbody tr")).toHaveCount(1);
  });
});
