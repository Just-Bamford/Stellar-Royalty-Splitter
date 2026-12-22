/**
 * Applies preference changes made in another tab, or by "Reset to defaults",
 * to this tab's theme, language and layout (#1629).
 */

import { useEffect, useRef } from "react";
import i18n from "../i18n";
import { useUIStore } from "../store/uiStore";
import { resolveIsDark, subscribePreferences } from "../lib/userPreferences";

export function usePreferenceSync(onSidebarOpenChange: (open: boolean) => void): void {
  const setIsDark = useUIStore((s) => s.setIsDark);
  // Keep the latest callback without resubscribing on every render.
  const sidebarCallback = useRef(onSidebarOpenChange);
  sidebarCallback.current = onSidebarOpenChange;

  useEffect(
    () =>
      subscribePreferences((prefs) => {
        setIsDark(resolveIsDark(prefs.theme));
        // null means "detect": changeLanguage() without a code re-runs detection.
        const current = i18n.language?.split("-")[0];
        if (prefs.language === null) void i18n.changeLanguage();
        else if (prefs.language !== current) void i18n.changeLanguage(prefs.language);
        sidebarCallback.current(prefs.sidebarOpen);
      }),
    [setIsDark],
  );
}
