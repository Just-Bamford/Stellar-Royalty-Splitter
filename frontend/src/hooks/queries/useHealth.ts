import { useQuery } from "@tanstack/react-query";
import { api } from "../../api";
import { QUERY_STALE_TIMES } from "../../lib/queryClient";

/**
 * Fetches the current system health status.
 * Query key: ["health"]
 *
 * The 30-second freshness/refetch window replaces the manual interval in
 * HealthDashboard.tsx (#832).
 */
export function useHealth() {
  return useQuery({
    queryKey: ["health"],
    queryFn: () => api.getHealth(),
    staleTime: QUERY_STALE_TIMES.frequentlyUpdated,
    refetchInterval: QUERY_STALE_TIMES.frequentlyUpdated,
  });
}

/**
 * Fetches historical health snapshots for the given number of past hours.
 * Query key: ["healthHistory", hours]
 */
export function useHealthHistory(hours: number = 24) {
  return useQuery({
    queryKey: ["healthHistory", hours],
    queryFn: () => api.getHealthHistory(hours),
    staleTime: QUERY_STALE_TIMES.frequentlyUpdated,
    refetchInterval: QUERY_STALE_TIMES.frequentlyUpdated,
  });
}

/**
 * Fetches SLA statistics for the given number of past days.
 * Query key: ["healthSla", days]
 */
export function useHealthSla(days: number = 30) {
  return useQuery({
    queryKey: ["healthSla", days],
    queryFn: () => api.getHealthSla(days),
    staleTime: QUERY_STALE_TIMES.frequentlyUpdated,
    refetchInterval: QUERY_STALE_TIMES.frequentlyUpdated,
  });
}
