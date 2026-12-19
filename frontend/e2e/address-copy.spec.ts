import { test, expect } from "@playwright/test";

test("contract address is selectable and copy button is keyboard accessible", async ({ page }) => {
  const contractAddress = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

  await page.addInitScript((address) => {
    localStorage.setItem("srs_help_seen", "1");
    localStorage.setItem("srs_onboarding_completed", "true");
    localStorage.setItem("lastContractId", address);
  }, contractAddress);

  await page.goto("/");

  const addressInput = page.getByTestId("contract-address-input");
  await expect(addressInput).toBeVisible();
  await expect(addressInput).toHaveValue(contractAddress);

  await addressInput.focus();
  const selected = await addressInput.evaluate((element: HTMLInputElement) => ({
    start: element.selectionStart,
    end: element.selectionEnd,
  }));
  expect(selected.start).toBe(0);
  expect(selected.end).toBe(contractAddress.length);

  const copyButton = page.getByRole("button", { name: "Copy contract ID" });
  await copyButton.focus();
  await expect(copyButton).toBeFocused();

  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async () => undefined },
    });
  });
  await copyButton.press("Enter");
  await expect(page.getByRole("button", { name: "Copied to clipboard" })).toBeVisible();
});
