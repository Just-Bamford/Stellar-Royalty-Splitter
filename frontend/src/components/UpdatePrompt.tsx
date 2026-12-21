import { useEffect, useState } from "react";

/**
 * UpdatePrompt (#1615)
 *
 * Tells the user that a new version of the app has been downloaded by the
 * service worker and lets them switch to it with one click. The page keeps
 * running the current version until they choose to refresh, so nothing they
 * are typing is lost by an automatic reload.
 */

type ApplyUpdate = () => void;
type Listener = (apply: ApplyUpdate) => void;

let pendingUpdate: ApplyUpdate | null = null;
const listeners = new Set<Listener>();

/** Called by the service worker registration when a new version is waiting. */
export function notifyUpdateAvailable(apply: ApplyUpdate): void {
  pendingUpdate = apply;
  listeners.forEach((l) => l(apply));
}

/** Test helper: forget any announced update. */
export function resetUpdatePrompt(): void {
  pendingUpdate = null;
}

export function UpdatePrompt(): JSX.Element | null {
  const [apply, setApply] = useState<ApplyUpdate | null>(() => pendingUpdate);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const listener: Listener = (fn) => {
      setApply(() => fn);
      setDismissed(false);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  if (!apply || dismissed) return null;

  return (
    <div
      role="region"
      aria-label="App update"
      aria-live="polite"
      data-testid="update-prompt"
      style={{
        position: "fixed",
        bottom: "1rem",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 10000,
        display: "flex",
        gap: "0.75rem",
        alignItems: "center",
        padding: "0.75rem 1rem",
        borderRadius: "0.5rem",
        background: "#1e1b4b",
        color: "#fff",
        boxShadow: "0 4px 16px rgba(0, 0, 0, 0.25)",
      }}
    >
      <span>A new version is available.</span>
      <button type="button" onClick={() => apply()}>
        Refresh
      </button>
      <button type="button" aria-label="Dismiss update notice" onClick={() => setDismissed(true)}>
        Later
      </button>
    </div>
  );
}
