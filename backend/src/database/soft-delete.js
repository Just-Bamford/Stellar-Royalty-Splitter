/**
 * Soft deletes (#1621).
 *
 * Deleting a user-owned record marks it with `deletedAt` (plus who deleted it
 * and why) instead of removing the row. Normal queries exclude rows where
 * `deletedAt IS NOT NULL`; admins can list and restore them, and every delete,
 * restore and purge is written to `deletion_log`. Rows are only removed for
 * good by `purgeExpiredSoftDeletes()` once they have been deleted for longer
 * than the retention period (SOFT_DELETE_RETENTION_DAYS, default 30).
 *
 * Every function takes the database handle as an argument (the default is the
 * app database), so the logic can be tested without the native driver.
 */
import { db as appDb, countWrite } from "./core.js";

/** Resources that use soft deletes: API name -> table. */
export const SOFT_DELETE_RESOURCES = {
  templates: { table: "royalty_split_templates", label: "Royalty split template" },
  "distribution-schedules": { table: "distribution_schedules", label: "Distribution schedule" },
  "payment-schedules": { table: "payment_schedules", label: "Payment schedule" },
};

export const DEFAULT_SOFT_DELETE_RETENTION_DAYS = 30;

/** SQL fragment for normal queries. */
export const NOT_DELETED = "deletedAt IS NULL";

export class UnknownResourceError extends Error {
  constructor(resource) {
    super(`Unknown soft-delete resource: ${resource}`);
    this.name = "UnknownResourceError";
  }
}

function tableOf(resource) {
  const entry = SOFT_DELETE_RESOURCES[resource];
  if (!entry) throw new UnknownResourceError(resource);
  return entry.table;
}

/** SQL statements, kept in one place so they are easy to review (and to fake in tests). */
export const SQL = {
  softDelete: (table, scopeColumn) =>
    `UPDATE ${table} SET deletedAt = ?, deletedBy = ?, deleteReason = ? WHERE id = ? AND ${NOT_DELETED}` +
    (scopeColumn ? ` AND ${scopeColumn} = ?` : ""),
  restore: (table) =>
    `UPDATE ${table} SET deletedAt = NULL, deletedBy = NULL, deleteReason = NULL WHERE id = ? AND deletedAt IS NOT NULL`,
  listDeleted: (table) =>
    `SELECT * FROM ${table} WHERE deletedAt IS NOT NULL ORDER BY deletedAt DESC, id DESC LIMIT ? OFFSET ?`,
  expiredIds: (table) => `SELECT id FROM ${table} WHERE deletedAt IS NOT NULL AND deletedAt <= ?`,
  purge: (table) => `DELETE FROM ${table} WHERE id = ? AND deletedAt IS NOT NULL AND deletedAt <= ?`,
  log: `INSERT INTO deletion_log (resource, recordId, action, actor, reason, at) VALUES (?, ?, ?, ?, ?, ?)`,
  history: `SELECT * FROM deletion_log WHERE resource = ? AND recordId = ? ORDER BY id ASC`,
  tableExists: `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
  columns: (table) => `PRAGMA table_info(${table})`,
};

const nowIso = (now) => (now ?? new Date()).toISOString();

function log(db, resource, recordId, action, actor, reason, at) {
  db.prepare(SQL.log).run(resource, String(recordId), action, actor ?? "system", reason ?? null, at);
}

/**
 * Soft-deletes one record. `scope` limits the delete to rows owned by a
 * caller, e.g. { column: "walletAddress", value: wallet }.
 * Returns true when a live row was marked deleted.
 */
export function softDeleteRecord(resource, id, { actor, reason, scope, now } = {}, db = appDb) {
  const table = tableOf(resource);
  const at = nowIso(now);
  const params = [at, actor ?? "system", reason ?? null, id];
  if (scope) params.push(scope.value);
  const result = db.prepare(SQL.softDelete(table, scope?.column)).run(...params);
  if (!result?.changes) return false;
  log(db, resource, id, "deleted", actor, reason, at);
  countWrite?.();
  return true;
}

/** Restores a soft-deleted record. Returns true when a deleted row was restored. */
export function restoreRecord(resource, id, { actor, reason, now } = {}, db = appDb) {
  const table = tableOf(resource);
  const result = db.prepare(SQL.restore(table)).run(id);
  if (!result?.changes) return false;
  log(db, resource, id, "restored", actor, reason, nowIso(now));
  countWrite?.();
  return true;
}

/** Soft-deleted rows of a resource, most recently deleted first. */
export function listDeletedRecords(resource, { limit = 50, offset = 0 } = {}, db = appDb) {
  return db.prepare(SQL.listDeleted(tableOf(resource))).all(limit, offset);
}

/** Delete / restore / purge history of one record, oldest first. */
export function getDeletionHistory(resource, id, db = appDb) {
  tableOf(resource);
  return db.prepare(SQL.history).all(resource, String(id));
}

/**
 * Permanently removes rows that have been soft-deleted for longer than
 * `retentionDays`. Returns the number purged per resource.
 */
export function purgeExpiredSoftDeletes(
  retentionDays = DEFAULT_SOFT_DELETE_RETENTION_DAYS,
  { now, actor = "retention-job" } = {},
  db = appDb,
) {
  const days = Math.max(1, Number(retentionDays) || DEFAULT_SOFT_DELETE_RETENTION_DAYS);
  const current = now ?? new Date();
  const cutoff = new Date(current.getTime() - days * 86_400_000).toISOString();
  const purged = {};
  for (const [resource, { table }] of Object.entries(SOFT_DELETE_RESOURCES)) {
    if (!db.prepare(SQL.tableExists).get(table)) continue;
    const ids = db.prepare(SQL.expiredIds(table)).all(cutoff).map((r) => r.id);
    let count = 0;
    for (const id of ids) {
      const result = db.prepare(SQL.purge(table)).run(id, cutoff);
      if (result?.changes) {
        count += 1;
        log(db, resource, id, "purged", actor, `retention ${days} days`, current.toISOString());
      }
    }
    purged[resource] = count;
  }
  return { retentionDays: days, cutoff, purged };
}

/**
 * Migration helper: adds the soft-delete columns to every resource table that
 * exists and lacks them, and creates deletion_log. Idempotent.
 */
export function addSoftDeleteColumns(db = appDb) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS deletion_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      resource TEXT NOT NULL,
      recordId TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('deleted', 'restored', 'purged')),
      actor TEXT NOT NULL,
      reason TEXT,
      at DATETIME NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_deletion_log_record ON deletion_log(resource, recordId);
  `);
  for (const { table } of Object.values(SOFT_DELETE_RESOURCES)) {
    if (!db.prepare(SQL.tableExists).get(table)) continue;
    const existing = new Set((db.prepare(SQL.columns(table)).all() ?? []).map((c) => c.name));
    for (const [column, type] of [["deletedAt", "DATETIME"], ["deletedBy", "TEXT"], ["deleteReason", "TEXT"]]) {
      if (!existing.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_deleted_at ON ${table}(deletedAt)`);
  }
}
