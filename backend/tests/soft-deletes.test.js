/**
 * Soft deletes, restore, audit trail and retention purge (#1621).
 *
 * better-sqlite3 is mocked for the backend suite, so these tests drive the
 * soft-delete module through an in-memory database that implements exactly the
 * statements in `SQL` and fails on anything else.
 */
import express from "express";
import request from "supertest";
import {
  NOT_DELETED,
  SOFT_DELETE_RESOURCES,
  SQL,
  addSoftDeleteColumns,
  getDeletionHistory,
  listDeletedRecords,
  purgeExpiredSoftDeletes,
  restoreRecord,
  softDeleteRecord,
} from "../src/database/soft-delete.js";
import { createAdminDeletedRouter } from "../src/routes/admin-deleted.js";
import { CONFIG_OPTIONS, createConfigManager } from "../src/config/index.js";

function fakeDb(tables = {}) {
  const data = Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.map((r) => ({ ...r }))]));
  const log = [];
  const executed = [];
  const statements = new Map();
  const add = (sql, impl) => statements.set(sql, impl);

  for (const { table } of Object.values(SOFT_DELETE_RESOURCES)) {
    const rows = () => data[table] ?? [];
    add(SQL.softDelete(table), {
      run: (at, by, reason, id) => {
        const row = rows().find((r) => r.id === id && r.deletedAt == null);
        if (row) Object.assign(row, { deletedAt: at, deletedBy: by, deleteReason: reason });
        return { changes: row ? 1 : 0 };
      },
    });
    add(SQL.softDelete(table, "walletAddress"), {
      run: (at, by, reason, id, wallet) => {
        const row = rows().find((r) => r.id === id && r.deletedAt == null && r.walletAddress === wallet);
        if (row) Object.assign(row, { deletedAt: at, deletedBy: by, deleteReason: reason });
        return { changes: row ? 1 : 0 };
      },
    });
    add(SQL.restore(table), {
      run: (id) => {
        const row = rows().find((r) => r.id === id && r.deletedAt != null);
        if (row) Object.assign(row, { deletedAt: null, deletedBy: null, deleteReason: null });
        return { changes: row ? 1 : 0 };
      },
    });
    add(SQL.listDeleted(table), {
      all: (limit, offset) =>
        rows()
          .filter((r) => r.deletedAt != null)
          .sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : b.id - a.id))
          .slice(offset, offset + limit),
    });
    add(SQL.expiredIds(table), {
      all: (cutoff) => rows().filter((r) => r.deletedAt != null && r.deletedAt <= cutoff).map((r) => ({ id: r.id })),
    });
    add(SQL.purge(table), {
      run: (id, cutoff) => {
        const i = rows().findIndex((r) => r.id === id && r.deletedAt != null && r.deletedAt <= cutoff);
        if (i >= 0) rows().splice(i, 1);
        return { changes: i >= 0 ? 1 : 0 };
      },
    });
    add(SQL.columns(table), { all: () => Object.keys(rows()[0] ?? { id: 1 }).map((name) => ({ name })) });
  }
  add(SQL.log, {
    run: (resource, recordId, action, actor, reason, at) => {
      log.push({ id: log.length + 1, resource, recordId, action, actor, reason, at });
      return { changes: 1 };
    },
  });
  add(SQL.history, { all: (resource, recordId) => log.filter((e) => e.resource === resource && e.recordId === recordId) });
  add(SQL.tableExists, { get: (name) => (name in data ? { name } : undefined) });

  return {
    data,
    log,
    executed,
    prepare(sql) {
      const impl = statements.get(sql);
      if (!impl) throw new Error(`Unexpected SQL: ${sql}`);
      return impl;
    },
    exec(sql) {
      executed.push(sql);
      const alter = /ALTER TABLE (\w+) ADD COLUMN (\w+)/.exec(sql);
      if (alter) for (const row of data[alter[1]]) row[alter[2]] = null;
    },
  };
}

const NOW = new Date("2026-12-21T12:00:00.000Z");
const daysAgo = (n) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const WALLET = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function seeded() {
  return fakeDb({
    royalty_split_templates: [
      { id: 1, walletAddress: WALLET, name: "A", deletedAt: null, deletedBy: null, deleteReason: null },
      { id: 2, walletAddress: "GOTHER", name: "B", deletedAt: null, deletedBy: null, deleteReason: null },
    ],
    distribution_schedules: [
      { id: 10, contractId: "C1", deletedAt: null, deletedBy: null, deleteReason: null },
      { id: 11, contractId: "C1", deletedAt: daysAgo(31), deletedBy: "GX", deleteReason: "old" },
      { id: 12, contractId: "C1", deletedAt: daysAgo(5), deletedBy: "GX", deleteReason: "recent" },
    ],
  });
}

describe("soft delete", () => {
  test("marks the row deleted instead of removing it, with actor and reason", () => {
    const db = seeded();
    expect(softDeleteRecord("distribution-schedules", 10, { actor: "GX", reason: "duplicate", now: NOW }, db)).toBe(true);
    expect(db.data.distribution_schedules.find((r) => r.id === 10)).toMatchObject({
      deletedAt: NOW.toISOString(),
      deletedBy: "GX",
      deleteReason: "duplicate",
    });
    expect(db.data.distribution_schedules).toHaveLength(3);
    expect(db.log).toEqual([expect.objectContaining({ resource: "distribution-schedules", recordId: "10", action: "deleted", actor: "GX", reason: "duplicate" })]);
  });

  test("is scoped to the owner when a scope is given", () => {
    const db = seeded();
    const scope = { column: "walletAddress", value: WALLET };
    expect(softDeleteRecord("templates", 2, { actor: WALLET, scope }, db)).toBe(false);
    expect(softDeleteRecord("templates", 1, { actor: WALLET, scope }, db)).toBe(true);
  });

  test("deleting twice or deleting a missing row reports false and logs nothing", () => {
    const db = seeded();
    expect(softDeleteRecord("distribution-schedules", 11, {}, db)).toBe(false);
    expect(softDeleteRecord("distribution-schedules", 999, {}, db)).toBe(false);
    expect(db.log).toEqual([]);
  });

  test("normal queries exclude deleted rows", () => {
    expect(NOT_DELETED).toBe("deletedAt IS NULL");
  });

  test("rejects unknown resources", () => {
    expect(() => softDeleteRecord("users", 1, {}, seeded())).toThrow(/Unknown soft-delete resource/);
  });
});

describe("admin view and restore", () => {
  test("lists deleted rows, most recently deleted first", () => {
    const rows = listDeletedRecords("distribution-schedules", { limit: 10, offset: 0 }, seeded());
    expect(rows.map((r) => r.id)).toEqual([12, 11]);
  });

  test("restores a deleted row and records it in the trail", () => {
    const db = seeded();
    expect(restoreRecord("distribution-schedules", 12, { actor: "role:admin", reason: "mistake", now: NOW }, db)).toBe(true);
    expect(db.data.distribution_schedules.find((r) => r.id === 12)).toMatchObject({ deletedAt: null, deletedBy: null, deleteReason: null });
    expect(restoreRecord("distribution-schedules", 12, {}, db)).toBe(false);
    expect(getDeletionHistory("distribution-schedules", 12, db).map((e) => e.action)).toEqual(["restored"]);
  });
});

describe("retention purge", () => {
  test("hard-deletes only rows deleted longer ago than the retention period", () => {
    const db = seeded();
    const result = purgeExpiredSoftDeletes(30, { now: NOW }, db);
    expect(result.purged).toEqual({ templates: 0, "distribution-schedules": 1 });
    expect(db.data.distribution_schedules.map((r) => r.id)).toEqual([10, 12]);
    expect(db.log).toEqual([expect.objectContaining({ recordId: "11", action: "purged", actor: "retention-job" })]);
  });

  test("respects a longer configured retention", () => {
    const db = seeded();
    expect(purgeExpiredSoftDeletes(60, { now: NOW }, db).purged["distribution-schedules"]).toBe(0);
  });

  test("skips tables that do not exist", () => {
    const db = seeded();
    expect(purgeExpiredSoftDeletes(30, { now: NOW }, db).purged).not.toHaveProperty("payment-schedules");
  });

  test("retention is configurable, defaults to 30 days and cannot go below 30", () => {
    const option = CONFIG_OPTIONS.find((o) => o.key === "SOFT_DELETE_RETENTION_DAYS");
    expect(option).toMatchObject({ default: 30, min: 30, runtime: true });
    const cfg = createConfigManager({ env: { SOFT_DELETE_RETENTION_DAYS: "7" }, fileValues: {}, store: null });
    expect(cfg.validate().ok).toBe(false);
  });
});

describe("migration", () => {
  test("adds the columns only to existing tables that lack them, and is idempotent", () => {
    const db = fakeDb({ distribution_schedules: [{ id: 1, contractId: "C" }] });
    addSoftDeleteColumns(db);
    const alters = db.executed.filter((s) => s.startsWith("ALTER"));
    expect(alters).toEqual([
      "ALTER TABLE distribution_schedules ADD COLUMN deletedAt DATETIME",
      "ALTER TABLE distribution_schedules ADD COLUMN deletedBy TEXT",
      "ALTER TABLE distribution_schedules ADD COLUMN deleteReason TEXT",
    ]);
    expect(db.executed.some((s) => s.includes("CREATE TABLE IF NOT EXISTS deletion_log"))).toBe(true);

    db.executed.length = 0;
    addSoftDeleteColumns(db);
    expect(db.executed.filter((s) => s.startsWith("ALTER"))).toEqual([]);
  });
});

describe("admin API", () => {
  const TOKEN = "test-admin-token-1621";
  let previous;
  beforeAll(() => {
    previous = process.env.ADMIN_ROTATE_TOKEN;
    process.env.ADMIN_ROTATE_TOKEN = TOKEN;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.ADMIN_ROTATE_TOKEN;
    else process.env.ADMIN_ROTATE_TOKEN = previous;
  });

  function appWith(db) {
    const app = express();
    app.use(express.json());
    app.use(
      "/admin/deleted",
      createAdminDeletedRouter({
        listDeletedRecords: (r, q) => listDeletedRecords(r, q, db),
        getDeletionHistory: (r, id) => getDeletionHistory(r, id, db),
        restoreRecord: (r, id, o) => restoreRecord(r, id, o, db),
        purgeExpiredSoftDeletes: (days, o) => purgeExpiredSoftDeletes(days, { ...o, now: NOW }, db),
        retentionDays: () => 30,
      }),
    );
    return app;
  }
  const auth = { Authorization: `Bearer ${TOKEN}` };

  test("requires admin credentials", async () => {
    const res = await request(appWith(seeded())).get("/admin/deleted/distribution-schedules");
    expect(res.status).toBeGreaterThanOrEqual(401);
    expect(res.status).toBeLessThan(404);
  });

  test("lists, restores and shows history", async () => {
    const db = seeded();
    const app = appWith(db);
    const list = await request(app).get("/admin/deleted/distribution-schedules").set(auth);
    expect(list.status).toBe(200);
    expect(list.body.items.map((r) => r.id)).toEqual([12, 11]);

    const restore = await request(app).post("/admin/deleted/distribution-schedules/12/restore").set(auth).send({ reason: "mistake" });
    expect(restore.status).toBe(200);
    expect(restore.body.restored).toBe(true);

    const again = await request(app).post("/admin/deleted/distribution-schedules/12/restore").set(auth).send({});
    expect(again.status).toBe(404);

    const history = await request(app).get("/admin/deleted/distribution-schedules/12/history").set(auth);
    expect(history.body.history.map((e) => e.action)).toEqual(["restored"]);
  });

  test("runs the purge on demand and rejects unknown resources", async () => {
    const app = appWith(seeded());
    const purge = await request(app).post("/admin/deleted/purge").set(auth).send({});
    expect(purge.status).toBe(200);
    expect(purge.body.purged["distribution-schedules"]).toBe(1);
    expect((await request(app).get("/admin/deleted/users").set(auth)).status).toBe(404);
    expect((await request(app).get("/admin/deleted/templates?limit=0").set(auth)).status).toBe(400);
  });
});
