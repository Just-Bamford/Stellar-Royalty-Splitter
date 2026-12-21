import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const migrationsDirectory = path.join(__dirname, "migrations");

export async function loadMigrations(directory = migrationsDirectory) {
  const files = fs.readdirSync(directory)
    .filter((file) => file.endsWith(".js"))
    .sort();
  return Promise.all(files.map(async (file) => ({
    name: file,
    migration: await import(pathToFileURL(path.join(directory, file)).href),
  })));
}

function ensureTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS transactions (id INTEGER PRIMARY KEY, contractId TEXT, status TEXT);
    CREATE TABLE IF NOT EXISTS distribution_payouts (id INTEGER PRIMARY KEY, transactionId INTEGER);
  `);
  db.exec(`CREATE TABLE IF NOT EXISTS deployment_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
}

export async function migrateUp(db, directory = migrationsDirectory) {
  ensureTable(db);
  for (const { name, migration } of await loadMigrations(directory)) {
    if (db.prepare("SELECT 1 FROM deployment_migrations WHERE name = ?").get(name)) continue;
    const apply = db.transaction(() => {
      migration.up(db);
      db.prepare("INSERT INTO deployment_migrations (name) VALUES (?)").run(name);
    });
    apply();
  }
  return db.prepare("SELECT name FROM deployment_migrations ORDER BY name").all().map((row) => row.name);
}

export async function migrateDown(db, directory = migrationsDirectory) {
  ensureTable(db);
  const applied = db.prepare("SELECT name FROM deployment_migrations ORDER BY name DESC LIMIT 1").get();
  if (!applied) return null;
  const entry = (await loadMigrations(directory)).find(({ name }) => name === applied.name);
  if (!entry || typeof entry.migration.down !== "function") {
    throw new Error(`Migration ${applied.name} does not define down()`);
  }
  const rollback = db.transaction(() => {
    entry.migration.down(db);
    db.prepare("DELETE FROM deployment_migrations WHERE name = ?").run(applied.name);
  });
  rollback();
  return applied.name;
}

export async function verifyMigrationCycle({ dbPath = ":memory:", directory = migrationsDirectory } = {}) {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(dbPath);
  try {
    const started = performance.now();
    const applied = await migrateUp(db, directory);
    const upMs = performance.now() - started;
    const rolledBack = await migrateDown(db, directory);
    const remaining = db.prepare("SELECT COUNT(*) AS count FROM deployment_migrations").get()?.count ?? 0;
    return { applied, rolledBack, remaining, upMs };
  } finally {
    db.close?.();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const command = process.argv[2] ?? "up";
  const dbPath = process.env.DATABASE_PATH ?? path.join(__dirname, "..", "..", "audit.db");
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(dbPath);
  try {
    if (command === "up") console.log(JSON.stringify({ applied: await migrateUp(db) }));
    else if (command === "down") console.log(JSON.stringify({ rolledBack: await migrateDown(db) }));
    else if (command === "verify") console.log(JSON.stringify(await verifyMigrationCycle()));
    else throw new Error(`Unknown migration command: ${command}`);
  } finally {
    db.close?.();
  }
}
