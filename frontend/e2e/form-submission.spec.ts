/**
 * E2E tests for form submission debounce (#1668).
 *
 * Rapid repeat submits (double click, repeated Enter) must not create
 * duplicate submissions, and the submit button must not stay stuck in
 * its submitting state after the submission settles.
 */
import { test, expect } from "@playwright/test";

const walletAddress = `G${"A".repeat(55)}`;

async function setupFeedPage(page: import("@playwright/test").Page) {
  await page.addInitScript((address) => {
    localStorage.setItem("srs_help_seen", "1");
    localStorage.setItem("srs_currentPage", "feed");
    (window as Window & { freighter?: unknown }).freighter = {
      getAddress: async () => ({ address }),
      requestAccess: async () => ({ address }),
    };
  }, walletAddress);
  await page.goto("/");
}

test.describe("form submission debounce (#1668)", () => {
  test("double submit on the feed composer posts a single update", async ({ page }) => {
    await setupFeedPage(page);

    const composer = page.getByPlaceholder(/Share a milestone/i);
    await expect(composer).toBeVisible();
    await composer.fill("E2E debounce check update");

    // Fire two submit events back-to-back, as rapid clicks / Enter
    // presses do before the button can re-render as disabled.
    await composer.evaluate((textarea) => {
      const form = textarea.closest("form");
      if (!form) throw new Error("composer form not found");
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    await expect(page.getByText("E2E debounce check update")).toHaveCount(1);

    // Button is not stuck submitting once the submission settles.
    const postButton = page.getByRole("button", { name: /Post Update/i });
    await expect(postButton).toHaveAttribute("aria-busy", "false");
  });

  test("rapid double click on Post Update posts a single update", async ({ page }) => {
    await setupFeedPage(page);

    const composer = page.getByPlaceholder(/Share a milestone/i);
    await expect(composer).toBeVisible();
    await composer.fill("E2E double click update");

    // Two clicks in the same tick: after the first, the button is
    // disabled (submitting, then empty composer), so a real second
    // click cannot land — dispatch both before it can re-render.
    await page.getByRole("button", { name: /Post Update/i }).evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });

    await expect(page.getByText("E2E double click update")).toHaveCount(1);
  });
});
