import { useQuery } from "@tanstack/react-query";
import { api } from "../../api";
import { QUERY_STALE_TIMES } from "../../lib/queryClient";

/**
 * Fetches secondary royalty stats (total sales, royalties generated, last distribution).
 * Query key: ["royaltyStats", contractId]
 */
export function useRoyaltyStats(contractId: string | undefined) {
  return useQuery({
    queryKey: ["royaltyStats", contractId],
    queryFn: () => api.getRoyaltyStats(contractId!),
    enabled: !!contractId,
    staleTime: QUERY_STALE_TIMES.analytics,
  });
}
