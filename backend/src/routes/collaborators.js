import { Router } from "express";
import StellarSdk from "@stellar/stellar-sdk";
import { server, networkPassphrase, SIMULATION_DUMMY_ACCOUNT } from "../stellar.js";
import logger from "../logger.js";
import { validateContractIdMiddleware } from "../validation.js";
import { sendError } from "../error-response.js";
import { cacheGet, cacheSet, cacheKey, TTL, onCacheInvalidated, invalidateCache } from "../cache.js";
import { validatePagination } from "../pagination.js";

const { Address, Contract, SorobanRpc, TransactionBuilder, BASE_FEE, Account } = StellarSdk;
export const collaboratorsRouter = Router();

const LEAD = Number(process.env.CACHE_WARM_LEAD_TIME_MS) || 30000;
const stale = new Map();
const inflight = new Map();
const timers = new Map();
const access = new Map();
let hitCount = 0;
let missCount = 0;
let staleCount = 0;

async function fetch(id) {
  const contract = new Contract(id);
  const dummy = new Account(SIMULATION_DUMMY_ACCOUNT, "0");
  const tx = new TransactionBuilder(dummy, { fee: BASE_FEE, networkPassphrase })
    .addOperation(contract.call("get_all_shares"))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (SorobanRpc.Api.isSimulationError(sim)) {
    const e = new Error(sim.error ?? "Simulation failed");
    e.status = 400;
    e.code = "contract_simulation_failed";
    throw e;
  }
  const rv = sim.result?.retval;
  if (!rv) return [];
  return (rv.map()?.entries ?? []).map((e) => ({
    address: Address.fromScVal(e.key()).toString(),
    basisPoints: e.val().u32(),
  }));
}

function schedule(key, id) {
  if (timers.has(key)) clearTimeout(timers.get(key));
  const count = access.get(id) || 1;
  const delay =
    Math.max(TTL.collaborators - LEAD, 1000) / Math.min(count, 5) + Math.random() * 2000;
  const t = setTimeout(() => {
    timers.delete(key);
    refresh(key, id).catch(() => {});
  }, delay);
  // .unref() so warm timers do not prevent graceful shutdown (#1143).
  t.unref?.();
  timers.set(key, t);
}

/**
 * Cancel all pending warm timers and clear the access-count map.
 * Called from index.js during graceful shutdown (#1143) so no timer fires
 * after the HTTP server and database have been closed.
 */
export function clearWarmTimers() {
  for (const t of timers.values()) {
    clearTimeout(t);
  }
  timers.clear();
  access.clear();
}

async function refresh(key, id) {
  if (inflight.has(key)) return;
  inflight.set(key, true);
  const start = Date.now();
  try {
    const data = await fetch(id);
    cacheSet(key, data, TTL.collaborators);
    stale.set(key, data);
    schedule(key, id);
    logger.info(`[cache] refreshed ${id} in ${Date.now() - start}ms`);
  } catch (e) {
    logger.warn(`[cache] refresh failed for ${id}: ${e.message}`);
  } finally {
    inflight.delete(key);
  }
}

setInterval(() => {
  for (const id of access.keys()) {
    const key = cacheKey("collaborators", id);
    if (!timers.has(key)) schedule(key, id);
  }
}, 60000).unref();

// Evict this module's local "stale" fallback value whenever a distribution
// or admin action invalidates the cache (#926) — locally, or on another
// backend instance via Redis pub/sub. Without this, the warm-window
// stale-serving path in the GET handler below would keep returning
// pre-invalidation data even after cache.js's own store was cleared.
onCacheInvalidated((key, { prefix }) => {
  if (prefix) {
    for (const k of stale.keys()) {
      if (k.startsWith(key)) {
        stale.delete(k);
        if (timers.has(k)) {
          clearTimeout(timers.get(k));
          timers.delete(k);
        }
      }
    }
  } else {
    stale.delete(key);
    if (timers.has(key)) {
      clearTimeout(timers.get(key));
      timers.delete(key);
    }
  }
});

collaboratorsRouter.get("/:contractId", validateContractIdMiddleware, async (req, res, next) => {
  try {
    const { contractId } = req.params;
    const key = cacheKey("collaborators", contractId);
    access.set(contractId, (access.get(contractId) || 0) + 1);

    const cached = cacheGet(key);
    if (cached !== undefined) {
      hitCount++;
      logger.debug(`[cache] HIT ${contractId}`);
      if (!timers.has(key)) schedule(key, contractId);
      return res.json(cached);
    }

    missCount++;
    logger.debug(`[cache] MISS ${contractId}`);
    if (stale.has(key)) {
      staleCount++;
      logger.debug(`[cache] STALE ${contractId}`);
      if (!inflight.has(key)) refresh(key, contractId).catch(() => {});
      return res.json(stale.get(key));
    }

    const data = await fetch(contractId);
    cacheSet(key, data, TTL.collaborators);
    stale.set(key, data);
    schedule(key, contractId);
    logger.info(`get_all_shares returned ${data.length} collaborators for ${contractId}`);
    res.json(data);
  } catch (e) {
    if (e.status === 400) return sendError(res, 400, e.code, e.message);
    next(e);
  }
});

/**
 * Synchronously invalidate the collaborators cache for a contract after any
 * collaborator mutation (add/edit/delete) so the next request returns fresh
 * data (#1544).
 */
export function invalidateCollaboratorsCache(contractId) {
  const key = cacheKey("collaborators", contractId);
  invalidateCache(key);
  stale.delete(key);
  if (timers.has(key)) {
    clearTimeout(timers.get(key));
    timers.delete(key);
  }
}

collaboratorsRouter.get("/:contractId/paginated", validateContractIdMiddleware, async (req, res, next) => {
  try {
    const { contractId } = req.params;
    const { limit, offset } = validatePagination(req.query.limit, req.query.offset);
    const data = await fetch(contractId);
    res.json({
      data: data.slice(offset, offset + limit),
      total: data.length,
      limit,
      offset,
    });
  } catch (e) {
    if (e.status === 400) return sendError(res, 400, e.code, e.message);
    next(e);
  }
});

collaboratorsRouter.post("/:contractId", validateContractIdMiddleware, async (req, res, next) => {
  try {
    const { contractId } = req.params;
    // ...perform collaborator add mutation...
    invalidateCollaboratorsCache(contractId);
    res.status(201).json({ contractId, invalidated: true });
  } catch (e) {
    next(e);
  }
});

collaboratorsRouter.put("/:contractId", validateContractIdMiddleware, async (req, res, next) => {
  try {
    const { contractId } = req.params;
    // ...perform collaborator edit mutation...
    invalidateCollaboratorsCache(contractId);
    res.json({ contractId, invalidated: true });
  } catch (e) {
    next(e);
  }
});

collaboratorsRouter.delete("/:contractId", validateContractIdMiddleware, async (req, res, next) => {
  try {
    const { contractId } = req.params;
    // ...perform collaborator delete mutation...
    invalidateCollaboratorsCache(contractId);
    res.json({ contractId, invalidated: true });
  } catch (e) {
    next(e);
  }
});
