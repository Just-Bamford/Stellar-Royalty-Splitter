/**
 * Client-side mirror of the contract's `is_collaborator(addr) -> bool`
 * entrypoint (#746).
 *
 * The frontend already fetches the full collaborator list in one call
 * (`api.getCollaborators`, backed by the contract's `get_all_shares` —
 * see backend/src/routes/collaborators.js), so a membership check against
 * data already in memory never needs its own RPC round trip. This helper
 * exists so call sites don't each reimplement the same `.some(...)` /
 * `.find(...)` address comparison, and so the comparison semantics (exact,
 * case-sensitive match — Stellar addresses are case-sensitive base32) stay
 * consistent everywhere a component needs to answer "is this address a
 * registered collaborator?".
 */

export interface CollaboratorLike {
  address: string;
}

/**
 * Returns true if `address` matches a collaborator in `collaborators`.
 *
 * Mirrors the contract's `is_collaborator`: a `null`/`undefined`/empty
 * address never matches, and comparison is an exact string match (no
 * normalization — Stellar addresses are already canonical base32 strings).
 */
export function isCollaborator(
  collaborators: CollaboratorLike[] | null | undefined,
  address: string | null | undefined,
): boolean {
  if (!address || !collaborators || collaborators.length === 0) {
    return false;
  }
  return collaborators.some((c) => c.address === address);
}

/**
 * Returns the collaborator entry matching `address`, or `undefined` if
 * `address` is not a registered collaborator. Useful when the caller also
 * needs the matched collaborator's other fields (e.g. basisPoints) rather
 * than just a boolean.
 */
export function findCollaborator<T extends CollaboratorLike>(
  collaborators: T[] | null | undefined,
  address: string | null | undefined,
): T | undefined {
  if (!address || !collaborators || collaborators.length === 0) {
    return undefined;
  }
  return collaborators.find((c) => c.address === address);
}

/**
 * Collaborator list cache configuration (#1549).
 *
 * The collaborator list is cached for five minutes. The cache is scoped by
 * contract ID so that mutations on one contract never invalidate (or read
 * stale data from) another contract's list.
 */
export const COLLABORATORS_CACHE_TTL_MS = 5 * 60 * 1000;

export const COLLABORATORS_QUERY_KEY = 'collaborators' as const;

/**
 * Builds the React Query key for a contract's collaborator list. Scoping the
 * key by contract ID keeps the cache per-contract rather than global.
 */
export function collaboratorsQueryKey(contractId: string): readonly [typeof COLLABORATORS_QUERY_KEY, string] {
  return [COLLABORATORS_QUERY_KEY, contractId] as const;
}

/** Minimal structural type for the React Query client we depend on. */
export interface QueryClientLike {
  invalidateQueries(options: { queryKey: readonly unknown[] }): unknown;
  removeQueries?(options: { queryKey: readonly unknown[] }): unknown;
}

/**
 * Invalidates the cached collaborator list for `contractId` so the next query
 * refetches fresh data. Call this after any successful collaborator mutation
 * (add / edit / delete).
 */
export function invalidateCollaboratorsCache(
  queryClient: QueryClientLike,
  contractId: string,
): void {
  queryClient.invalidateQueries({ queryKey: collaboratorsQueryKey(contractId) });
}

/**
 * Clears (removes) the cached collaborator list for `contractId`. Used by the
 * manual refresh path so the next query always refetches fresh data.
 */
export function clearCollaboratorsCache(
  queryClient: QueryClientLike,
  contractId: string,
): void {
  const key = collaboratorsQueryKey(contractId);
  if (typeof queryClient.removeQueries === 'function') {
    queryClient.removeQueries({ queryKey: key });
  } else {
    queryClient.invalidateQueries({ queryKey: key });
  }
}
