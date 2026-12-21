/**
 * Application configuration (#1618).
 *
 * One schema describes every option the server reads at startup: its type,
 * default, allowed range and whether it may be changed while the server runs.
 * Each value is resolved with a fixed precedence, highest first:
 *
 *   1. environment variable
 *   2. database override (set at runtime through the admin API)
 *   3. JSON config file (CONFIG_FILE, or backend/config.json when present)
 *   4. built-in default
 *
 * `validateConfig()` checks the merged result on startup and the server refuses
 * to start when anything is invalid. `getConfig(key)` returns the effective
 * value at call time, so code that reads it per request picks up runtime
 * overrides on the next request without a redeploy. See docs/CONFIGURATION.md.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_ROOT = path.join(__dirname, "..", "..");

const int = (min, max) => z.coerce.number().int().min(min).max(max);

/**
 * Every documented option. `runtime: true` options can be overridden through
 * the admin API and take effect on the next request; the rest are read once
 * at startup. `secret: true` values are never returned by the API.
 */
export const CONFIG_OPTIONS = [
  { key: "NODE_ENV", type: "string", default: "development", description: "Runtime environment (development, test, production, ...)." },
  { key: "PORT", type: "integer", min: 1, max: 65535, default: 3001, description: "HTTP port the API listens on." },
  { key: "LOG_LEVEL", type: "enum", values: ["error", "warn", "info", "debug"], caseInsensitive: true, default: "info", description: "Minimum log level (case-insensitive)." },
  { key: "LOG_RETENTION_DAYS", type: "integer", min: 1, max: 3650, default: 30, runtime: true, description: "Days application logs are kept before pruning." },
  { key: "DATABASE_PATH", type: "string", optional: true, description: "SQLite database file; when unset, audit.db in the backend folder." },
  { key: "STELLAR_NETWORK", type: "string", default: "testnet", description: "Stellar network the contracts live on (testnet, mainnet/public, or a network passphrase)." },
  { key: "HORIZON_URL", type: "url", optional: true, description: "Horizon server URL; when unset, the public Horizon for STELLAR_NETWORK." },
  { key: "FRONTEND_ORIGIN", type: "string", optional: true, description: "Allowed CORS origin(s); required in production (see cors-config)." },
  { key: "CORS_PREFLIGHT_MAX_AGE", type: "integer", min: 0, max: 86400, default: 86400, description: "Seconds browsers may cache a CORS preflight." },
  { key: "RATE_LIMIT_WINDOW_MS", type: "integer", min: 1000, max: 3600000, default: 60000, description: "Window for the public rate limiter." },
  { key: "RATE_LIMIT_MAX", type: "integer", min: 1, max: 1000000, default: 100, runtime: true, description: "Requests per window per IP without an API key." },
  { key: "RATE_LIMIT_AUTH_MAX", type: "integer", min: 1, max: 1000000, default: 1000, runtime: true, description: "Requests per window per API key." },
  { key: "RATE_LIMIT_WRITE_MAX", type: "integer", min: 1, max: 100000, default: 10, runtime: true, description: "Write requests per window per client." },
  { key: "RATE_LIMIT_READ_MAX", type: "integer", min: 1, max: 100000, default: 30, runtime: true, description: "Rate-limited read requests per window per client." },
  { key: "RATE_LIMIT_SIMULATE_MAX", type: "integer", min: 1, max: 100000, default: 20, description: "Simulation requests per window per client." },
  { key: "RATE_LIMIT_ADMIN_MAX", type: "integer", min: 1, max: 10000, default: 5, description: "Admin requests per minute per client." },
  { key: "MAX_REQUEST_BODY_SIZE", type: "size", default: "10kb", description: "Largest accepted JSON body (e.g. 10kb, 1mb)." },
  { key: "REQUEST_TIMEOUT_MS", type: "integer", min: 1000, max: 600000, default: 30000, description: "Time before a request is answered with 503." },
  { key: "KEEP_ALIVE_TIMEOUT_MS", type: "integer", min: 1000, max: 600000, default: 35000, description: "HTTP keep-alive timeout." },
  { key: "HEADERS_TIMEOUT_MS", type: "integer", min: 1000, max: 600000, default: 40000, description: "HTTP headers timeout; must exceed KEEP_ALIVE_TIMEOUT_MS." },
  { key: "SOFT_DELETE_RETENTION_DAYS", type: "integer", min: 30, max: 3650, default: 30, runtime: true, description: "Days a soft-deleted record stays restorable before it is permanently removed." },
  { key: "ADMIN_ROTATE_TOKEN", type: "string", optional: true, secret: true, description: "Bearer token for legacy admin endpoints." },
];

const OPTIONS_BY_KEY = new Map(CONFIG_OPTIONS.map((o) => [o.key, o]));

function schemaFor(option) {
  let s;
  switch (option.type) {
    case "integer":
      s = int(option.min, option.max);
      break;
    case "enum":
      s = option.caseInsensitive
        ? z.preprocess((v) => (typeof v === "string" ? v.toLowerCase() : v), z.enum(option.values))
        : z.enum(option.values);
      break;
    case "url":
      s = z.string().url();
      break;
    case "size":
      s = z.string().regex(/^\d+(b|kb|mb)$/i, "must be a size such as 10kb or 1mb");
      break;
    default:
      s = z.string().min(1);
  }
  return option.optional ? s.optional() : s;
}

const CONFIG_SCHEMA = z
  .object(Object.fromEntries(CONFIG_OPTIONS.map((o) => [o.key, schemaFor(o)])))
  .strict()
  .superRefine((cfg, ctx) => {
    if (cfg.HEADERS_TIMEOUT_MS <= cfg.KEEP_ALIVE_TIMEOUT_MS) {
      ctx.addIssue({ code: "custom", path: ["HEADERS_TIMEOUT_MS"], message: "must be greater than KEEP_ALIVE_TIMEOUT_MS" });
    }
  });

export class ConfigValidationError extends Error {
  constructor(errors) {
    super(`Invalid configuration:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
    this.name = "ConfigValidationError";
    this.errors = errors;
  }
}

/** Reads the JSON config file. Returns {} when it does not exist. */
export function readConfigFile(file = process.env.CONFIG_FILE ?? path.join(BACKEND_ROOT, "config.json")) {
  const resolved = path.isAbsolute(file) ? file : path.join(BACKEND_ROOT, file);
  if (!fs.existsSync(resolved)) {
    if (process.env.CONFIG_FILE && file === process.env.CONFIG_FILE) {
      throw new ConfigValidationError([`CONFIG_FILE ${file} does not exist`]);
    }
    return {};
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, "utf8"));
  } catch (err) {
    throw new ConfigValidationError([`config file ${resolved} is not valid JSON: ${err.message}`]);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigValidationError([`config file ${resolved} must contain a JSON object`]);
  }
  return parsed;
}

/** Database-backed store for runtime overrides (table app_config, migration 29). */
export function createDatabaseStore(getDb) {
  return {
    load() {
      const rows = getDb().prepare("SELECT key, value FROM app_config").all() ?? [];
      return new Map(rows.map((r) => [r.key, JSON.parse(r.value)]));
    },
    save(key, value, actor, reason, previous) {
      const db = getDb();
      db.prepare(
        `INSERT INTO app_config (key, value, updatedBy, updatedAt) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedBy = excluded.updatedBy, updatedAt = CURRENT_TIMESTAMP`,
      ).run(key, JSON.stringify(value), actor);
      db.prepare(
        "INSERT INTO app_config_history (key, oldValue, newValue, changedBy, reason) VALUES (?, ?, ?, ?, ?)",
      ).run(key, previous === undefined ? null : JSON.stringify(previous), JSON.stringify(value), actor, reason ?? null);
    },
    remove(key, actor, reason, previous) {
      const db = getDb();
      db.prepare("DELETE FROM app_config WHERE key = ?").run(key);
      db.prepare(
        "INSERT INTO app_config_history (key, oldValue, newValue, changedBy, reason) VALUES (?, ?, NULL, ?, ?)",
      ).run(key, previous === undefined ? null : JSON.stringify(previous), actor, reason ?? null);
    },
  };
}

/**
 * Creates a configuration manager. Everything is injectable so tests (and
 * tools) can resolve configuration without touching process.env or the DB.
 */
export function createConfigManager({ env = process.env, fileValues, store = null } = {}) {
  let overrides = null;
  const file = () => (fileValues === undefined ? (fileValues = readConfigFile()) : fileValues);
  const dbOverrides = () => {
    if (overrides === null) {
      try {
        overrides = store ? store.load() : new Map();
      } catch {
        // Table not created yet (e.g. before migrations ran): no overrides.
        overrides = new Map();
      }
    }
    return overrides;
  };

  function sourceOf(key) {
    const option = OPTIONS_BY_KEY.get(key);
    if (env[key] !== undefined && env[key] !== "") return { source: "env", raw: env[key] };
    if (option?.runtime && dbOverrides().has(key)) return { source: "database", raw: dbOverrides().get(key) };
    if (Object.prototype.hasOwnProperty.call(file(), key)) return { source: "file", raw: file()[key] };
    return { source: "default", raw: option?.default };
  }

  function resolveAll() {
    const raw = {};
    const sources = {};
    for (const option of CONFIG_OPTIONS) {
      const { source, raw: value } = sourceOf(option.key);
      if (value !== undefined) raw[option.key] = value;
      sources[option.key] = source;
    }
    const unknownFileKeys = Object.keys(file()).filter((k) => !OPTIONS_BY_KEY.has(k));
    return { raw, sources, unknownFileKeys };
  }

  /** Validates the merged configuration; returns { ok, values, sources, errors }. */
  function validate() {
    const { raw, sources, unknownFileKeys } = resolveAll();
    const errors = unknownFileKeys.map((k) => `${k}: unknown option in config file`);
    const parsed = CONFIG_SCHEMA.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        errors.push(`${key} (from ${sources[key] ?? "unknown"}): ${issue.message}`);
      }
    }
    return { ok: errors.length === 0, values: parsed.success ? parsed.data : null, sources, errors };
  }

  /** Effective, typed value of one option at call time. */
  function get(key) {
    const option = OPTIONS_BY_KEY.get(key);
    if (!option) throw new Error(`Unknown configuration option: ${key}`);
    const { raw } = sourceOf(key);
    const parsed = schemaFor(option).safeParse(raw);
    // An invalid value can only come from env/file, which startup validation rejects;
    // fall back to the default rather than serving a request with garbage.
    return parsed.success ? parsed.data : option.default;
  }

  /** Options and effective values for display; secrets are redacted. */
  function describe() {
    const { sources } = resolveAll();
    return CONFIG_OPTIONS.map((o) => ({
      key: o.key,
      type: o.type,
      default: o.default ?? null,
      ...(o.min !== undefined ? { min: o.min, max: o.max } : {}),
      ...(o.values ? { values: o.values } : {}),
      runtime: Boolean(o.runtime),
      description: o.description,
      source: sources[o.key],
      value: o.secret ? (sourceOf(o.key).raw === undefined ? null : "[redacted]") : (get(o.key) ?? null),
    }));
  }

  function requireRuntime(key) {
    const option = OPTIONS_BY_KEY.get(key);
    if (!option) throw new ConfigValidationError([`${key}: unknown option`]);
    if (!option.runtime) throw new ConfigValidationError([`${key}: can only be changed by redeploying (set it in the environment or config file)`]);
    return option;
  }

  /** Stores a runtime override after validating it. Environment values still win. */
  function setOverride(key, value, { actor = "unknown", reason } = {}) {
    const option = requireRuntime(key);
    const parsed = schemaFor(option).safeParse(value);
    if (!parsed.success) throw new ConfigValidationError(parsed.error.issues.map((i) => `${key}: ${i.message}`));
    const previous = dbOverrides().get(key);
    store?.save(key, parsed.data, actor, reason, previous);
    dbOverrides().set(key, parsed.data);
    return { key, value: get(key), source: sourceOf(key).source, shadowedByEnv: sourceOf(key).source === "env" };
  }

  /** Removes a runtime override; the value falls back to file or default. */
  function clearOverride(key, { actor = "unknown", reason } = {}) {
    requireRuntime(key);
    const previous = dbOverrides().get(key);
    store?.remove(key, actor, reason, previous);
    dbOverrides().delete(key);
    return { key, value: get(key), source: sourceOf(key).source };
  }

  /** Re-reads database overrides (e.g. after another instance changed them). */
  function reload() {
    overrides = null;
  }

  return { validate, get, describe, setOverride, clearOverride, reload };
}

let defaultManager = null;
let configDb = null;

/**
 * Called by the database module once migrations have run, so runtime
 * overrides can be read and stored. Keeps this module free of a database
 * import (loading configuration never opens the database by itself).
 */
export function useConfigDatabase(db) {
  configDb = db;
  defaultManager?.reload();
}

function requireConfigDb() {
  if (!configDb) throw new Error("Configuration database is not initialized yet");
  return configDb;
}

/** Process-wide manager backed by process.env, the config file and the database. */
export function getConfigManager() {
  if (!defaultManager) {
    defaultManager = createConfigManager({ store: createDatabaseStore(requireConfigDb) });
  }
  return defaultManager;
}

export function getConfig(key) {
  return getConfigManager().get(key);
}

/** Startup check: throws ConfigValidationError listing every invalid option. */
export function validateConfig() {
  const result = getConfigManager().validate();
  if (!result.ok) throw new ConfigValidationError(result.errors);
  return result;
}
