/**
 * Shared helper for invalidating every cache entry associated with a
 * contractId after a distribution or admin action (#926, #1544).
 *
 * A single contractId can be cached under several different keys —
 * `collaborators:{contractId}`, `contractState:{contractId}:{tokenId}`,
 * `history:{contractId}:...`, `vesting:{contractId}:...` — so a plain
 * `invalidateContract(contractId)` (the pre-#926 behavior in
 * distribute.js/batch-distribute.js/initialize.js) never actually matched any
 * of them and was a silent no-op. This helper invalidates every namespaced
 * key with that contractId as a prefix component, both locally and (via
 * invalidateCacheDistributed) across every other backend instance sharing
 * REDIS_URL.
 *
 * Invalidation is performed synchronously (the local cache is cleared before
 * this function returns) so that a mutation followed immediately by a read
 * never observes stale data (#1544).
 */

import { invalidateCacheDistributed } from "./cache.js";

const INVALIDATED_RESOURCE_TYPES = [
  "collaborators",
  "contractState",
  "history",
  "vesting",
];

/**
 * Invalidate every cached entry (in-memory + Redis, local + distributed)
 * that relates to a given contractId, across every resource type cache.js
 * knows about.
 *
 * @param {string} contractId
 * @param {{ reason?: string }} [options]
 */
export function invalidateContractCaches(contractId, { reason } = {}) {
  if (contractId === undefined || contractId === null || contractId === "") {
    return;
  }

  const id = String(contractId);

  for (const resourceType of INVALIDATED_RESOURCE_TYPES) {
    invalidateCacheDistributed(`${resourceType}:${id}`, { prefix: true, reason });
  }
}