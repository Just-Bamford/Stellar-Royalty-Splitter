import { Router } from "express";
import StellarSdk from "@stellar/stellar-sdk";
import {
  isContractInitialized,
  server,
  networkPassphrase,
  addressToScVal,
  getConfiguredContractId,
  getContractVersionFromContract,
  getNetworkLabel,
} from "../stellar.js";
import { validateContractIdMiddleware, validateContractId } from "../validation.js";
import { validatePagination } from "../pagination.js";
import { sendError } from "../error-response.js";
import { cacheGet, cacheSet, cacheKey, TTL, clearCache, onCacheInvalidated } from "../cache.js";

const { Address, Contract, SorobanRpc, TransactionBuilder, BASE_FEE, Account, scValToNative } = StellarSdk;

export const contractRouter = Router();

// ---- Cache warming infrastructure ----
// This implements human friendly cache warming with stale data support.
// Note: In a production system, this would query an "active-contracts" table
// to determine which contracts to warm. Here we use access frequency as a proxy.
const CACHE_WARM_LEAD_TIME_MS = parseInt(process.env.CACHE_WARM_LEAD_TIME_MS || "30000", 10);

// Metadata for cache entries: tracks expiration, timers, stale value, etc.
const cacheMetadata = new Map();

const metrics = {
  hits: 0,
  misses: 0,
  staleServes: 0,
  refreshLatencyMs: [],
};

// Log metrics periodically (only outside Jest test environment)
let metricsInterval = null;
const isTestEnvironment = typeof global.jest !== "undefined";
if (!isTestEnvironment) {
  metricsInterval = setInterval(() => {
    console.log(
      `[cache-warm] hits ${metrics.hits}, misses ${metrics.misses}, stale-serves ${metrics.staleServes}`
    );
    if (metrics.refreshLatencyMs.length > 0) {
      console.log(
        `[cache-warm] avg refresh-latency: ${metrics.refreshLatencyMs.reduce((a, b) => a + b, 0) / metrics.refreshLatencyMs.length} ms`
      );
    }
  }, 60 * 1000);

  // Allow this interval to not block process exit
  if (metricsInterval.unref) {
    metricsInterval.unref();
  }
}

// Export cleanup function for tests
export function cleanupMetricsInterval() {
  if (metricsInterval) clearInterval(metricsInterval);
}

// Export for test cleanup
export { metricsInterval };

function getMetadata(key) {
  let meta = cacheMetadata.get(key);
  if (!meta) {
    meta = {
      expiresAt: 0,
      refreshAt: 0,
      inFlight: false,
      staleValue: null, // last known value for stale reads
      timer: null,
      contractId: null,
      tokenId: null,
      accessCount: 0,
    };
    cacheMetadata.set(key, meta);
  }
  return meta;
}

function scheduleRefresh(key, contractId, tokenId, delayMm) {
  const meta = getMetadata(key);
  if (meta.timer) clearTimeout(meta.timer);
  meta.timer = setTimeout(() => {
    refreshContractState(key, contractId, tokenId);
  }, delayMm);
  if (meta.timer.unref) meta.timer.unref(); // Don't keep process alive
  // Store contract/id for refresh operations.
  meta.contractId = contractId;
  meta.tokenId = tokenId;
}

async function refreshContractState(key, contractId, tokenId) {
  const meta = getMetadata(key);
  if (meta.inFlight) return; // Prevent duplicate refreshes
  meta.inFlight = true;
  const start = Date.now();
  try {
    const state = await readContractState(contractId, tokenId);
    cacheSet(key, state, TTL.contractState);
    const now = Date.now();
    const expiresAt = now + TTL.contractState * 1000;
    meta.expiresAt = expiresAt;
    meta.refreshAt = expiresAt - CACHE_WARM_LEAD_TIME_MS;
    meta.staleValue = null; // clear stale since fresh data is available
    // Schedule next refresh.
    scheduleRefresh(key, contractId, tokenId, CACHE_WARM_LEAD_TIME_MS);
    metrics.refreshLatencyMs.push(Date.now() - start);
  } catch (err) {
    // Graceful degradation: keep stale data if refresh fails.
    console.error(`Cache refresh failed for contract contractId: ${err.message}`);
  } finally {
    meta.inFlight = false;
  }
}

function warmCacheGet(key) {
  const meta = getMetadata(key);
  const cached = cacheGet(key);
  if (cached !== undefined) {
    // Fresh cache hit.
    metrics.hits++;
    meta.accessCount++;
    // Trigger refresh early if we are within lead time window.
    if (meta.expiresAt - Date.now() <= CACHE_WARM_LEAD_TIME_MS && !meta.inFlight) {
      scheduleRefresh(key, meta.contractId, meta.tokenId, 0);
    }
    return cached;
  }

  // Cache miss or expired: check for stale value.
  if (meta.staleValue !== null && meta.expiresAt > 0) {
    // Serve stale data and trigger background refresh.
    metrics.staleServes++;
    meta.accessCount++;
    if (!meta.inFlight) {
      refreshContractState(key, meta.contractId, meta.tokenId);
    }
    return meta.staleValue;
  }

  // True miss: no cache and no stale.
  metrics.misses++;
  return undefined;
}

function warmCacheSet(key, value, contractId, tokenId) {
  cacheSet(key, value, TTL.contractState);
  const now = Date.now();
  const expiresAt = now + TTL.contractState * 1000;
  const meta = getMetadata(key);
  meta.expiresAt = expiresAt;
  meta.refreshAt = expiresAt - CACHE_WARM_LEAD_TIME_MS;
  meta.staleValue = value; // snapshot for potential stale serving
  meta.contractId = contractId;
  meta.tokenId = tokenId;
  scheduleRefresh(key, contractId, tokenId, CACHE_WARM_LEAD_TIME_MS);
}

// ---- End of cache warming code ----

function getConfiguredTokenId() {
  return (
    process.env.ROYALTY_TOKEN_ID ?? process.env.TOKEN_CONTRACT_ID ?? process.env.TOKEN_ID ?? null
  );
}

function firstQueryValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function i128ScValToString(scVal) {
  const i128 = scVal?.i128?.();
  if (!i128) return "0";
  return ((BigInt(i128.hi()) << 64n) | BigInt(i128.lo())).toString();
}

function decodeShareMap(scVal) {
  const mapEntries = scVal?.map?.()?.entries ?? [];
  return mapEntries.map((entry) => ({
    address: StellarSdk.Address.fromScVal(entry.key()).toString(),
    basisPoints: entry.val().u32(),
  }));
}

async function simulateContractRead(contractId, method, args = []) {
  const contract = new Contract(contractId);
  const dummyAccount = new Account("GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJ5IAJTGKIN2ER7LBNVKOCCWN", "0");
  const tx = new TransactionBuilder(dummyAccount, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (SorobanRpc.Api.isSimulationError(sim)) {
    const error = new Error(sim.error ?? `${method} simulation failed`);
    error.status = 400;
    throw error;
  }

  return sim.result?.retval ?? null;
}

async function readContractState(contractId, tokenId) {
  const [adminVal, royaltyRateVal, recipientsVal, balanceVal] = await Promise.all([
    simulateContractRead(contractId, "get_admin"),
    simulateContractRead(contractId, "get_royalty_rate"),
    simulateContractRead(contractId, "get_all_shares"),
    simulateContractRead(contractId, "get_balance", [addressToScVal(tokenId)]),
  ]);

  return {
    contractId,
    adminAddress: adminVal ? StellarSdk.Address.fromScVal(adminVal).toString() : null,
    royaltyRate: royaltyRateVal?.u32?.() ?? 0,
    recipients: decodeShareMap(recipientsVal),
    balance: i128ScValToString(balanceVal),
    tokenId,
    network: getNetworkLabel(),
    networkPassphrase,
  };
}

function resolveStateRequest(req, res) {
  const contractId = firstQueryValue(req.query.contractId) ?? getConfiguredContractId();
  const tokenId = firstQueryValue(req.query.tokenId) ?? getConfiguredTokenId();

  if (!contractId) {
    sendError(
      res,
      400,
      "bad_request",
      "contractId query param required when no default contract is configured"
    );
    return null;
  }

  if (!validateContractId(contractId, res)) return null;

  if (!tokenId) {
    sendError(
      res,
      400,
      "bad_request",
      "tokenId query param required when no default token is configured"
    );
    return null;
  }

  if (!validateContractId(tokenId, res)) return null;

  return { contractId, tokenId };
}

export function _resetContractStateCache() {
  clearCache();
  cacheMetadata.clear();
}

// Synchronously invalidate every cache entry associated with a contract so
// subsequent reads return fresh data (#1544). Must be awaited before responding
// to any mutation.
export async function invalidateContractCaches(contractId) {
  const prefixes = [
    cacheKey("contractState", contractId),
    cacheKey("contractStatus", contractId),
    cacheKey("contractBalance", contractId),
    cacheKey("contractCollaboratorCount", contractId),
    cacheKey("contractSharesTotal", contractId),
    cacheKey("contractVersion", contractId),
  ];
  for (const prefix of prefixes) {
    await clearCache(prefix, { prefix: true });
  }
  for (const k of [...cacheMetadata.keys()]) {
    if (prefixes.some((prefix) => k.startsWith(prefix))) {
      const meta = cacheMetadata.get(k);
      if (meta?.timer) clearTimeout(meta.timer);
      cacheMetadata.delete(k);
    }
  }
}

// Evict this module's local warm-cache metadata (which holds the last-known
// staleValue served during the warm window) whenever a distribution or
// admin action invalidates the cache (#926) — locally, or on another
// backend instance via Redis pub/sub.
onCacheInvalidated((key, { prefix }) => {
  if (prefix) {
    for (const k of cacheMetadata.keys()) {
      if (k.startsWith(key)) {
        const meta = cacheMetadata.get(k);
        if (meta?.timer) clearTimeout(meta.timer);
        cacheMetadata.delete(k);
      }
    }
  } else {
    const meta = cacheMetadata.get(key);
    if (meta?.timer) clearTimeout(meta.timer);
    cacheMetadata.delete(key);
  }
});

contractRouter.get("/state", async (req, res, next) => {
  try {
    const stateRequest = resolveStateRequest(req, res);
    if (!stateRequest) return;

    const { contractId, tokenId } = stateRequest;
    const key = cacheKey("contractState", contractId, tokenId);

    // Check for collaborator pagination params
    const loadFull = req.query.loadFull === "true";
    const hasOffsetLimit = req.query.offset !== undefined || req.query.limit !== undefined;

    let state = warmCacheGet(key);
    if (state === undefined) {
      state = await readContractState(contractId, tokenId);
      warmCacheSet(key, state, contractId, tokenId);
    }

    // If requesting a subset of collaborators, slice the recipients array
    if (!loadFull && hasOffsetLimit && state.recipients) {
      const pagination = validatePagination(req.query.limit, req.query.offset);
      if (!pagination.valid) {
        return sendError(res, 400, "invalid_pagination", pagination.error);
      }
      const { limit, offset } = pagination;
      const totalCollaborators = state.recipients.length;
      const sliced = state.recipients.slice(offset, offset + limit);

      return res.json({
        ...state,
        recipients: sliced,
        collaborators_pagination: {
          offset,
          limit,
          total: totalCollaborators,
          hasNextPage: offset + limit < totalCollaborators,
          hasPrevPage: offset > 0,
        },
      });
    }

    res.json(state);
  } catch (err) {
    if (err.status) {
      return sendError(res, err.status, undefined, err.message);
    }
    next(err);
  }
});

contractRouter.get("/info", async (req, res, next) => {
  try {
    const stateRequest = resolveStateRequest(req, res);
    if (!stateRequest) return;

    const { contractId, tokenId } = stateRequest;
    const key = cacheKey("contractState", contractId, tokenId);

    let state = warmCacheGet(key);
    if (state === undefined) {
      state = await readContractState(contractId, tokenId);
      warmCacheSet(key, state, contractId, tokenId);
    }

    const info = { ...state };
    delete info.networkPassphrase;

    // Apply collaborator pagination if requested
    const loadFull = req.query.loadFull === "true";
    const hasOffsetLimit = req.query.offset !== undefined || req.query.limit !== undefined;

    if (!loadFull && hasOffsetLimit && info.recipients) {
      const pagination = validatePagination(req.query.limit, req.query.offset);
      if (!pagination.valid) {
        return sendError(res, 400, "invalid_pagination", pagination.error);
      }
      const { limit, offset } = pagination;
      const totalCollaborators = info.recipients.length;
      info.recipients = info.recipients.slice(offset, offset + limit);
      info.collaborators_pagination = {
        offset,
        limit,
        total: totalCollaborators,
        hasNextPage: offset + limit < totalCollaborators,
        hasPrevPage: offset > 0,
      };
    }

    res.json(info);
  } catch (err) {
    if (err.status) {
      return sendError(res, err.status, undefined, err.message);
    }
    next(err);
  }
});

contractRouter.get("/status/:contractId", validateContractIdMiddleware, async (req, res, next) => {
  try {
    const { contractId } = req.params;
    const cKey = cacheKey("contractStatus", contractId);
    const cached = cacheGet(cKey);
    if (cached !== undefined) {
      return res.json(cached);
    }

    const initialized = await isContractInitialized(contractId);
    const result = { initialized };
    if (initialized) {
      cacheSet(cKey, result, TTL.contractState);
    }
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/contract/balance/:contractId?tokenId=...
 * Returns the contract's token balance via simulation.
 * Response: { balance: string }
 */
contractRouter.get("/pending-distributions/:contractId", validateContractIdMiddleware, async (req, res, next) => {
  try {
    const contract = new Contract(req.params.contractId);
    const dummyAccount = new Account("GAAzI4TCR3TY5OJHCTJ2C4Q4SY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN", "0");
    const tx = new TransactionBuilder(dummyAccount, { fee: BASE_FEE, networkPassphrase })
      .addOperation(contract.call("get_approved_tokens"))
      .setTimeout(30)
      .build();
    const simulation = await server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(simulation)) {
      return sendError(res, 400, "contract_simulation_failed", simulation.error ?? "Unable to read pending distributions");
    }

    const tokens = (simulation.result?.retval?.vec?.() ?? []).map((entry) => Address.fromScVal(entry).toString());
    const balances = await Promise.all(tokens.map(async (tokenId) => {
      const token = new Contract(tokenId);
      const balanceTx = new TransactionBuilder(dummyAccount, { fee: BASE_FEE, networkPassphrase })
        .addOperation(token.call("balance", addressToScVal(req.params.contractId)))
        .setTimeout(30)
        .build();
      const balanceSimulation = await server.simulateTransaction(balanceTx);
      if (SorobanRpc.Api.isSimulationError(balanceSimulation)) return null;
      const amount = BigInt(scValToNative(balanceSimulation.result?.retval));
      return amount > 0n ? { tokenId, amount: amount.toString() } : null;
    }));
    // The contract has no per-collaborator claim queue: an approved token
    // with a positive contract balance is the authoritative pending work.
    const distributions = balances.filter(Boolean);
    return res.json({ distributions });
  } catch (error) {
    return next(error);
  }
});

contractRouter.get("/balance/:contractId", validateContractIdMiddleware, async (req, res, next) => {
  try {
    const { contractId } = req.params;
    const { tokenId } = req.query;
    if (!tokenId) return sendError(res, 400, "bad_request", "tokenId query param required");
    if (!validateContractId(tokenId, res)) return;

    const cKey = cacheKey("contractBalance", contractId, tokenId);
    const cached = cacheGet(cKey);
    if (cached !== undefined) {
      return res.json(cached);
    }

    const contract = new Contract(contractId);
    const dummyAccount = new Account("GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJ5IAJTGKIN2ER7LBNVKOCCWN", "0");
    const tx = new TransactionBuilder(dummyAccount, {
      fee: BASE_FEE,
      networkPassphrase,
    })
      .addOperation(contract.call("get_balance", addressToScVal(tokenId)))
      .setTimeout(30)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(sim)) {
      return sendError(res, 400, "contract_simulation_failed", sim.error ?? "Simulation failed");
    }

    const retval = sim.result?.retval;
    // get_balance returns i128
    const balance = retval?.i128?.()
      ? ((BigInt(retval.i128().hi()) << 64n) | BigInt(retval.i128().lo())).toString()
      : "0";

    const result = { balance };
    cacheSet(cKey, result, 15_000); // 15s TTL for volatile balance
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/contract/collaborator-count/:contractId
 * Returns the number of collaborators via simulation.
 * Response: { contractId, count: number }
 */
contractRouter.get(
  "/collaborator-count/:contractId",
  validateContractIdMiddleware,
  async (req, res, next) => {
    try {
      const { contractId } = req.params;
      const cKey = cacheKey("contractCollaboratorCount", contractId);
      const cached = cacheGet(cKey);
      if (cached !== undefined) {
        return res.json(cached);
      }

      const contract = new Contract(contractId);
      const dummyAccount = new Account(
        "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJ5IAJTGKIN2ER7LBNVKOCCWN",
        "0"
      );
      const tx = new TransactionBuilder(dummyAccount, {
        fee: BASE_FEE,
        networkPassphrase,
      })
        .addOperation(contract.call("collaborator_count"))
        .setTimeout(30)
        .build();

      const sim = await server.simulateTransaction(tx);
      if (SorobanRpc.Api.isSimulationError(sim)) {
        return sendError(res, 400, "contract_simulation_failed", sim.error ?? "Simulation failed");
      }

      const count = sim.result?.retval?.u32?.() ?? 0;
      const result = { contractId, count };
      cacheSet(cKey, result, TTL.contractState);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * GET /api/contract/shares-total/:contractId
 * Returns the sum of all collaborator shares via simulation.
 * Response: { contractId, totalShares: number }
 */
contractRouter.get(
  "/shares-total/:contractId",
  validateContractIdMiddleware,
  async (req, res, next) => {
    try {
      const { contractId } = req.params;
      const cKey = cacheKey("contractSharesTotal", contractId);
      const cached = cacheGet(cKey);
      if (cached !== undefined) {
        return res.json(cached);
      }

      const contract = new Contract(contractId);

      const dummyAccount = new Account(
        "GAAZI4PCR3TY5OJHCTJC2A4QSY6CJWJ5IAJTGKIN2ER7LBNVKOCCWN",
        "0"
      );
      const tx = new TransactionBuilder(dummyAccount, {
        fee: BASE_FEE,
        networkPassphrase,
      })
        .addOperation(contract.call("get_total_shares"))
        .setTimeout(30)
        .build();

      const sim = await server.simulateTransaction(tx);
      if (SorobanRpc.Api.isSimulationError(sim)) {
        return sendError(res, 400, "contract_simulation_failed", sim.error ?? "Simulation failed");
      }

      const resultVal = sim.result?.retval;
      const totalShares = resultVal?.u32?.() ?? 0;

      const result = { contractId, totalShares };
      cacheSet(cKey, result, TTL.contractState);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

/**
 * GET /api/contract/version/:contractId
 * Returns the on-chain contract version via simulation.
 * Response: { contractId, version: string }
 */
contractRouter.get("/version/:contractId", validateContractIdMiddleware, async (req, res, next) => {
  try {
    const { contractId } = req.params;
    const cKey = cacheKey("contractVersion", contractId);
    const cached = cacheGet(cKey);
    if (cached !== undefined) {
      return res.json(cached);
    }

    const initialized = await isContractInitialized(contractId);
    if (!initialized) {
      return sendError(res, 404, "not_found", "contract not initialized");
    }

    const version = await getContractVersionFromContract(contractId);
    if (!version) {
      return sendError(res, 404, "not_found", "contract version unavailable");
    }

    const result = { contractId, version };
    cacheSet(cKey, result, TTL.contractState);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

