import { QueryClient } from "@tanstack/react-query";

export const QUERY_STALE_TIMES = {
  frequentlyUpdated: 30_000,
  analytics: 2 * 60_000,
  collaboratorDirectory: 5 * 60_000,
} as const;

/**
 * Shared React Query client (#832).
 *
 * Defaults:
 * - staleTime 2 min — standard freshness window; individual hooks can use a
 *   shorter or longer category from QUERY_STALE_TIMES
 * - gcTime   5 min  — unused cache entries survive for 5 minutes before GC
 * - refetchOnWindowFocus true  — re-validates stale data when the user returns to the tab
 * - retry 1         — one automatic retry before surfacing an error to the UI
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: QUERY_STALE_TIMES.analytics,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: true,
      retry: 1,
    },
  },
});
