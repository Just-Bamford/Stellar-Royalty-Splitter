import { useCallback, useRef, useState } from "react";

export const DISPUTE_TRANSITION_TIMEOUT_MS = 30_000;

export type DisputeTransitionState = "idle" | "loading" | "error";

export type PerformDisputeTransition<TStatus extends string = string> = (
  disputeId: string,
  nextStatus: TStatus,
  adminResponse?: string,
) => Promise<void>;

/**
 * Wraps an async dispute status transition with a loading state, a hard
 * timeout, and an in-flight guard, so a slow network can't leave the UI
 * looking frozen forever (#1570).
 *
 * - While a transition is in flight, further calls are ignored rather than
 *   queued or restarted — this debounces rapid repeat clicks on the same
 *   action without any timer of its own.
 * - If `performTransition` hasn't settled after `timeoutMs`, the state
 *   moves to "error" and the guard is released so the user can retry; the
 *   original call is left to resolve or reject on its own and its result
 *   is ignored at that point (it no longer has anywhere to report to).
 */
export function useDisputeStatusTransition<TStatus extends string = string>(
  performTransition: PerformDisputeTransition<TStatus>,
  timeoutMs: number = DISPUTE_TRANSITION_TIMEOUT_MS,
) {
  const [state, setState] = useState<DisputeTransitionState>("idle");
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const reset = useCallback(() => {
    inFlightRef.current = false;
    setState("idle");
    setError(null);
  }, []);

  const transition = useCallback(
    async (disputeId: string, nextStatus: TStatus, adminResponse?: string): Promise<boolean> => {
      if (inFlightRef.current) return false;

      inFlightRef.current = true;
      setState("loading");
      setError(null);

      let timedOut = false;
      const timeoutId = setTimeout(() => {
        timedOut = true;
        inFlightRef.current = false;
        setState("error");
        setError("This is taking longer than expected. Please try again.");
      }, timeoutMs);

      try {
        await performTransition(disputeId, nextStatus, adminResponse);
        clearTimeout(timeoutId);
        if (timedOut) return false;
        inFlightRef.current = false;
        setState("idle");
        return true;
      } catch (err) {
        clearTimeout(timeoutId);
        if (timedOut) return false;
        inFlightRef.current = false;
        setState("error");
        setError(err instanceof Error ? err.message : "Failed to update dispute status.");
        return false;
      }
    },
    [performTransition, timeoutMs],
  );

  return { state, error, isLoading: state === "loading", transition, reset };
}

export default useDisputeStatusTransition;
