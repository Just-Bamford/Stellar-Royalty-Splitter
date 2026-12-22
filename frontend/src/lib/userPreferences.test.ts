/**
 * User preference persistence and cross-tab sync (#1629).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_PREFERENCES,
  LEGACY_LANGUAGE_KEY,
  LEGACY_THEME_KEY,
  USER_PREFERENCES_KEY,
  loadPreferences,
  resetPreferences,
  resolveIsDark,
  savePreferences,
  subscribePreferences,
} from "./userPreferences";

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("persistence", () => {
  test("returns defaults when nothing is stored", () => {
    expect(loadPreferences()).toEqual(DEFAULT_PREFERENCES);
  });

  test("theme, language and layout survive a reload", () => {
    savePreferences({ theme: "dark" });
    savePreferences({ language: "fr" });
    savePreferences({ sidebarOpen: false });
    // A reload only has localStorage to go on.
    expect(JSON.parse(localStorage.getItem(USER_PREFERENCES_KEY)!)).toEqual({
      theme: "dark",
      language: "fr",
      sidebarOpen: false,
    });
    expect(loadPreferences()).toEqual({ theme: "dark", language: "fr", sidebarOpen: false });
  });

  test("mirrors the legacy keys read by the theme store and the language detector", () => {
    savePreferences({ theme: "light", language: "es" });
    expect(localStorage.getItem(LEGACY_THEME_KEY)).toBe("light");
    expect(localStorage.getItem(LEGACY_LANGUAGE_KEY)).toBe("es");
    savePreferences({ theme: "system", language: null });
    expect(localStorage.getItem(LEGACY_THEME_KEY)).toBeNull();
    expect(localStorage.getItem(LEGACY_LANGUAGE_KEY)).toBeNull();
  });

  test("migrates preferences saved by earlier versions", () => {
    localStorage.setItem(LEGACY_THEME_KEY, "dark");
    localStorage.setItem(LEGACY_LANGUAGE_KEY, "de-DE");
    expect(loadPreferences()).toEqual({ theme: "dark", language: "de", sidebarOpen: true });
  });

  test("ignores corrupt or invalid stored values", () => {
    localStorage.setItem(USER_PREFERENCES_KEY, "{not json");
    expect(loadPreferences()).toEqual(DEFAULT_PREFERENCES);
    localStorage.setItem(USER_PREFERENCES_KEY, JSON.stringify({ theme: "neon", language: "xx", sidebarOpen: "no" }));
    expect(loadPreferences()).toEqual(DEFAULT_PREFERENCES);
  });

  test("keeps working when storage throws (quota or privacy mode)", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(() => savePreferences({ theme: "dark" })).not.toThrow();
  });
});

describe("reset", () => {
  test("restores every preference to its default", () => {
    savePreferences({ theme: "dark", language: "ja", sidebarOpen: false });
    expect(resetPreferences()).toEqual(DEFAULT_PREFERENCES);
    expect(loadPreferences()).toEqual(DEFAULT_PREFERENCES);
    expect(localStorage.getItem(USER_PREFERENCES_KEY)).toBeNull();
    expect(localStorage.getItem(LEGACY_THEME_KEY)).toBeNull();
    expect(localStorage.getItem(LEGACY_LANGUAGE_KEY)).toBeNull();
  });
});

describe("cross-tab sync", () => {
  test("reports a change written by another tab", () => {
    const seen = vi.fn();
    const stop = subscribePreferences(seen);
    // Simulate the other tab: it writes storage, and this tab gets a storage event.
    const value = JSON.stringify({ theme: "dark", language: "it", sidebarOpen: false });
    localStorage.setItem(USER_PREFERENCES_KEY, value);
    window.dispatchEvent(new StorageEvent("storage", { key: USER_PREFERENCES_KEY, newValue: value }));
    expect(seen).toHaveBeenCalledWith({ theme: "dark", language: "it", sidebarOpen: false });
    stop();
  });

  test("ignores unrelated storage keys and reacts to a full clear", () => {
    const seen = vi.fn();
    const stop = subscribePreferences(seen);
    window.dispatchEvent(new StorageEvent("storage", { key: "srs_currentPage", newValue: "x" }));
    expect(seen).not.toHaveBeenCalled();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(seen).toHaveBeenCalledWith(DEFAULT_PREFERENCES);
    stop();
  });

  test("reports changes and resets made in this tab", () => {
    const seen = vi.fn();
    const stop = subscribePreferences(seen);
    savePreferences({ sidebarOpen: false });
    expect(seen).toHaveBeenLastCalledWith(expect.objectContaining({ sidebarOpen: false }));
    resetPreferences();
    expect(seen).toHaveBeenLastCalledWith(DEFAULT_PREFERENCES);
    stop();
    savePreferences({ theme: "dark" });
    expect(seen).toHaveBeenCalledTimes(2);
  });
});

describe("resolveIsDark", () => {
  test("follows an explicit choice, or the OS for system", () => {
    expect(resolveIsDark("dark")).toBe(true);
    expect(resolveIsDark("light")).toBe(false);
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true }) as MediaQueryList));
    expect(resolveIsDark("system")).toBe(true);
  });
});
