/**
 * User preferences that must survive a reload and stay in step across tabs
 * (#1629): theme, language and layout.
 *
 * Everything is stored as one JSON record under `user_preferences`. The keys
 * the app used before (`theme`, read by the theme store, and `i18nextLng`,
 * read by the i18next language detector) are migrated on first read and kept
 * mirrored on every write, so existing readers keep working.
 *
 * Other tabs learn about changes through the browser's `storage` event; the
 * current tab through a `user-preferences-change` window event (the `storage`
 * event never fires in the tab that made the change). Use
 * `subscribePreferences` to receive both.
 */

import { SUPPORTED_LANGUAGES, type SupportedLanguage } from "../i18n/languages";

export const USER_PREFERENCES_KEY = "user_preferences";
export const PREFERENCES_CHANGE_EVENT = "user-preferences-change";

/** Keys written by earlier versions of the app; kept in sync for their readers. */
export const LEGACY_THEME_KEY = "theme";
export const LEGACY_LANGUAGE_KEY = "i18nextLng";

export type ThemePreference = "light" | "dark" | "system";

export interface UserPreferences {
  /** "system" follows the operating system's light/dark setting. */
  theme: ThemePreference;
  /** null means "detect from the browser". */
  language: SupportedLanguage | null;
  /** Layout: whether the Wallet & Contract sidebar is expanded. */
  sidebarOpen: boolean;
}

export const DEFAULT_PREFERENCES: Readonly<UserPreferences> = Object.freeze({
  theme: "system",
  language: null,
  sidebarOpen: true,
});

const SUPPORTED_CODES = new Set<string>(SUPPORTED_LANGUAGES.map((l) => l.code));

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null; // e.g. storage disabled by browser privacy settings
  }
}

function asTheme(value: unknown): ThemePreference | undefined {
  return value === "light" || value === "dark" || value === "system" ? value : undefined;
}

function asLanguage(value: unknown): SupportedLanguage | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const code = value.split("-")[0];
  return SUPPORTED_CODES.has(code) ? (code as SupportedLanguage) : undefined;
}

/** Validates a parsed record field by field; unknown or invalid fields fall back to defaults. */
export function sanitizePreferences(raw: unknown): UserPreferences {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    theme: asTheme(obj.theme) ?? DEFAULT_PREFERENCES.theme,
    language: asLanguage(obj.language) ?? DEFAULT_PREFERENCES.language,
    sidebarOpen: typeof obj.sidebarOpen === "boolean" ? obj.sidebarOpen : DEFAULT_PREFERENCES.sidebarOpen,
  };
}

/** Reads the stored preferences, migrating the legacy keys when no record exists yet. */
export function loadPreferences(): UserPreferences {
  const store = storage();
  if (!store) return { ...DEFAULT_PREFERENCES };
  const raw = store.getItem(USER_PREFERENCES_KEY);
  if (raw !== null) {
    try {
      return sanitizePreferences(JSON.parse(raw));
    } catch {
      return { ...DEFAULT_PREFERENCES };
    }
  }
  return sanitizePreferences({
    theme: asTheme(store.getItem(LEGACY_THEME_KEY)) ?? "system",
    language: asLanguage(store.getItem(LEGACY_LANGUAGE_KEY)) ?? null,
  });
}

function writeLegacyKeys(store: Storage, prefs: UserPreferences): void {
  if (prefs.theme === "system") store.removeItem(LEGACY_THEME_KEY);
  else store.setItem(LEGACY_THEME_KEY, prefs.theme);
  if (prefs.language === null) store.removeItem(LEGACY_LANGUAGE_KEY);
  else store.setItem(LEGACY_LANGUAGE_KEY, prefs.language);
}

function notify(prefs: UserPreferences): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<UserPreferences>(PREFERENCES_CHANGE_EVENT, { detail: prefs }));
}

/** Merges `patch` into the stored preferences, persists them and notifies listeners. */
export function savePreferences(patch: Partial<UserPreferences>): UserPreferences {
  const next = sanitizePreferences({ ...loadPreferences(), ...patch });
  const store = storage();
  if (store) {
    try {
      store.setItem(USER_PREFERENCES_KEY, JSON.stringify(next));
      writeLegacyKeys(store, next);
    } catch {
      // Quota exceeded or storage blocked: keep the in-memory change.
    }
  }
  notify(next);
  return next;
}

/** Restores every preference to its default and notifies listeners. */
export function resetPreferences(): UserPreferences {
  const store = storage();
  if (store) {
    try {
      store.removeItem(USER_PREFERENCES_KEY);
      store.removeItem(LEGACY_THEME_KEY);
      store.removeItem(LEGACY_LANGUAGE_KEY);
    } catch {
      // ignore
    }
  }
  const defaults = { ...DEFAULT_PREFERENCES };
  notify(defaults);
  return defaults;
}

/**
 * Calls `onChange` whenever the preferences change, in this tab or another
 * one. Returns a function that stops listening.
 */
export function subscribePreferences(onChange: (prefs: UserPreferences) => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (event: StorageEvent) => {
    // key is null when another tab cleared all of localStorage.
    if (event.key === USER_PREFERENCES_KEY || event.key === null) onChange(loadPreferences());
  };
  const onLocal = (event: Event) => {
    const detail = (event as CustomEvent<UserPreferences>).detail;
    onChange(detail ? sanitizePreferences(detail) : loadPreferences());
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(PREFERENCES_CHANGE_EVENT, onLocal);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(PREFERENCES_CHANGE_EVENT, onLocal);
  };
}

/** Whether a theme preference means dark mode right now. */
export function resolveIsDark(theme: ThemePreference): boolean {
  if (theme !== "system") return theme === "dark";
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  );
}
