import { useCallback, useRef, useState } from "react";

/**
 * Guards a form submission against duplicate submits (#1668).
 *
 * Rapid clicks (or Enter presses) can fire a second submit before React
 * has re-rendered with a disabled button, so the in-flight flag lives in
 * a ref that flips synchronously, in addition to the `isSubmitting`
 * state used to disable the button and show a spinner. The flag is
 * always cleared when the submission settles — success or error — so
 * the button is re-enabled after either response.
 */
export function useSubmitGuard() {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const inFlightRef = useRef(false);

  /**
   * Run `submit` unless a submission is already in flight.
   * Resolves to `true` when the submission ran, `false` when it was
   * dropped as a duplicate. Errors from `submit` propagate to the
   * caller after the guard has been released.
   */
  const runSubmit = useCallback(
    async (submit: () => void | Promise<void>): Promise<boolean> => {
      if (inFlightRef.current) {
        return false;
      }
      inFlightRef.current = true;
      setIsSubmitting(true);
      try {
        await submit();
        return true;
      } finally {
        inFlightRef.current = false;
        setIsSubmitting(false);
      }
    },
    [],
  );

  return { isSubmitting, runSubmit };
}
