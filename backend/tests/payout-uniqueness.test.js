/**
 * ensurePayoutUniqueness (#1608): adds the UNIQUE (transactionId,
 * collaboratorAddress) index on startup, quarantining duplicates that would
 * block it instead of deleting them.
 */
import { describe, test, expect } from "@jest/globals";
import { hasNodeSqlite, openTestDb, createCoreSchema } from "./helpers/sqlite-test-db.js";

const { ensurePayoutUniqueness } = await import("../src/database/core.js");

const describeIfSqlite = hasNodeSqlite ? describe : describe.skip;

function seed(db) {
  createCoreSchema(db);
  db.exec(`INSERT INTO transactions (id, contractId, type, initiatorAddress) VALUES (1, 'C1', 'distribute', 'G')`);
  const insert = db.prepare(
    `INSERT INTO distribution_payouts_encrypted (transactionId, contractId, collaboratorAddress, amountReceived)
     VALUES (1, 'C1', ?, ?)`
  );
  insert.run("GA", "enc:v1:first");
  insert.run("GA", "enc:v1:dup-1");
  insert.run("GB", "enc:v1:b");
  insert.run("GA", "enc:v1:dup-2");
}

describeIfSqlite("ensurePayoutUniqueness", () => {
  test("quarantines existing duplicates, keeps the earliest row and adds the index", () => {
    const db = openTestDb();
    seed(db);

    expect(ensurePayoutUniqueness(db)).toEqual({ indexed: true, quarantined: 2 });

    const kept = db
      .prepare("SELECT collaboratorAddress, amountReceived FROM distribution_payouts_encrypted ORDER BY id")
      .all();
    expect(kept).toEqual([
      { collaboratorAddress: "GA", amountReceived: "enc:v1:first" },
      { collaboratorAddress: "GB", amountReceived: "enc:v1:b" },
    ]);
    const quarantined = db
      .prepare("SELECT amountReceived, quarantinedAt FROM distribution_payout_duplicates ORDER BY id")
      .all();
    expect(quarantined.map((row) => row.amountReceived)).toEqual(["enc:v1:dup-1", "enc:v1:dup-2"]);
    expect(quarantined.every((row) => row.quarantinedAt)).toBe(true);

    expect(() =>
      db
        .prepare(
          `INSERT INTO distribution_payouts_encrypted (transactionId, contractId, collaboratorAddress, amountReceived)
           VALUES (1, 'C1', 'GA', 'again')`
        )
        .run()
    ).toThrow(/UNIQUE constraint failed/);
  });

  test("is idempotent", () => {
    const db = openTestDb();
    seed(db);
    ensurePayoutUniqueness(db);
    expect(ensurePayoutUniqueness(db)).toEqual({ indexed: true, quarantined: 0 });
  });

  test("does nothing before the payouts table exists", () => {
    const db = openTestDb();
    expect(ensurePayoutUniqueness(db)).toEqual({ indexed: false, quarantined: 0 });
  });
});
