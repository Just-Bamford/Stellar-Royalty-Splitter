/**
 * Tests the pre-paint theme script in public/theme-init.js (#1638).
 *
 * The test runs the shipped file itself, so it checks what index.html loads
 * rather than a copy of the logic. The script must set data-theme from the
 * saved "theme" value before React mounts.
 */

import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Vitest runs from the frontend package root, so this resolves to the shipped file.
const scriptSource = readFileSync(resolve(process.cwd(), "public/theme-init.js"), "utf8");

function runThemeInit() {
  // The file is a self-invoking function, so evaluating it applies the theme.
  // eslint-disable-next-line no-new-func
  new Function(scriptSource)();
}

function mockMatchMedia(prefersDark: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: prefersDark,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

describe("theme-init.js (pre-paint theme)", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });

  afterEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    vi.restoreAllMocks();
  });

  test("applies the saved dark theme without waiting for React", () => {
    localStorage.setItem("theme", "dark");
    mockMatchMedia(false);

    runThemeInit();

    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    // The app root is still empty: the theme is applied before any render.
    expect(document.getElementById("root")).toBeNull();
  });

  test("a saved light choice overrides a dark OS preference", () => {
    localStorage.setItem("theme", "light");
    mockMatchMedia(true);

    runThemeInit();

    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  test("falls back to the OS colour scheme when nothing is saved", () => {
    mockMatchMedia(true);
    runThemeInit();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    document.documentElement.removeAttribute("data-theme");
    mockMatchMedia(false);
    runThemeInit();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  test("uses light when localStorage throws", () => {
    // src/test/setup.ts replaces localStorage with a stub instance, so spy on it directly.
    vi.spyOn(window.localStorage, "getItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    mockMatchMedia(true);

    expect(() => runThemeInit()).not.toThrow();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });
});
