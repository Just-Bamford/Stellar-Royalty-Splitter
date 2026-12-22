/**
 * A preference change from another tab (or "Reset to defaults") is applied to
 * this tab's theme, language and layout (#1629).
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const changeLanguage = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../i18n", () => ({ default: { language: "en", changeLanguage } }));
import { usePreferenceSync } from "../usePreferenceSync";
import { useUIStore } from "../../store/uiStore";
import { USER_PREFERENCES_KEY, resetPreferences } from "../../lib/userPreferences";

function otherTabWrites(prefs: object) {
  const value = JSON.stringify(prefs);
  localStorage.setItem(USER_PREFERENCES_KEY, value);
  window.dispatchEvent(new StorageEvent("storage", { key: USER_PREFERENCES_KEY, newValue: value }));
}

describe("usePreferenceSync", () => {
  beforeEach(() => {
    localStorage.clear();
    useUIStore.getState().setIsDark(false);
  });

  test("applies theme, language and layout changed in another tab", async () => {
    const setSidebarOpen = vi.fn();
    renderHook(() => usePreferenceSync(setSidebarOpen));

    act(() => otherTabWrites({ theme: "dark", language: "es", sidebarOpen: false }));

    expect(useUIStore.getState().isDark).toBe(true);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(changeLanguage).toHaveBeenCalledWith("es");
    expect(setSidebarOpen).toHaveBeenCalledWith(false);
  });

  test("reset brings the layout back to its default", () => {
    const setSidebarOpen = vi.fn();
    renderHook(() => usePreferenceSync(setSidebarOpen));
    act(() => {
      resetPreferences();
    });
    expect(setSidebarOpen).toHaveBeenLastCalledWith(true);
  });

  test("stops listening on unmount", () => {
    const setSidebarOpen = vi.fn();
    const { unmount } = renderHook(() => usePreferenceSync(setSidebarOpen));
    unmount();
    act(() => otherTabWrites({ theme: "light", language: null, sidebarOpen: false }));
    expect(setSidebarOpen).not.toHaveBeenCalled();
  });
});
