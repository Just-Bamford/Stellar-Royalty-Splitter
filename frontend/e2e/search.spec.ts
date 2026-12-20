import { test, expect, type Page } from "@playwright/test";

/**
 * Search autocomplete (#1610) in a real browser: suggestions, keyboard
 * selection, a slow API, and offline use of cached suggestions.
 */

// The offline service worker would take over fetches and bypass page.route
// stubs; this spec stubs the network directly instead.
test.use({ serviceWorkers: "block" });

async function setup(page: Page, suggestionDelayMs = 0) {
  await page.addInitScript(() => {
    window.localStorage.setItem("srs_help_seen", "1");
    window.localStorage.setItem("srs_onboarding_completed", "true");
  });
  await page.route("**/api/v1/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data: [] }) })
  );
  await page.route("**/api/v1/search/suggestions**", async (route) => {
    if (suggestionDelayMs) await new Promise((resolve) => setTimeout(resolve, suggestionDelayMs));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: [{ query: "royalty split" }, { query: "royalty payout" }] }),
    }).catch(() => {});
  });
  await page.route("**/api/v1/search?**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        data: { collaborators: [{ walletAddress: "GTEST", name: "Royalty Band" }], transactions: [], disputes: [], totalResults: 1 },
      }),
    })
  );
}

const searchBox = (page: Page) => page.getByRole("combobox", { name: /search collaborators/i });

test("suggestions appear quickly and can be chosen with the keyboard", async ({ page }) => {
  await setup(page);
  await page.goto("/");
  const input = searchBox(page);
  await input.fill("roy");

  await expect(page.getByRole("option", { name: "royalty split" })).toBeVisible({ timeout: 1000 });
  await input.press("ArrowDown");
  await input.press("ArrowDown");
  await expect(page.getByRole("option", { name: "royalty payout" })).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");

  await expect(input).toHaveValue("royalty payout");
  await expect(page.getByText("1 result for “royalty payout”.")).toBeVisible();
});

test("a slow suggestion API shows loading and never blocks searching", async ({ page }) => {
  await setup(page, 5000);
  await page.goto("/");
  const input = searchBox(page);
  await input.fill("roy");

  await expect(page.getByText("Loading suggestions…")).toBeVisible();
  await input.press("Enter");
  await expect(page.getByText("1 result for “roy”.")).toBeVisible();
});

test("cached suggestions keep working offline", async ({ page, context }) => {
  await setup(page);
  await page.goto("/");
  const input = searchBox(page);
  await input.fill("roy");
  await expect(page.getByRole("option", { name: "royalty split" })).toBeVisible();

  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await input.fill("");
  await input.fill("roya");

  await expect(page.getByText("Offline: showing saved suggestions.")).toBeVisible();
  await expect(page.getByRole("option", { name: "royalty split" })).toBeVisible();
});
