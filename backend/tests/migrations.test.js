import Database from "better-sqlite3";
import { migrateDown, migrateUp, verifyMigrationCycle } from "../src/database/migration-runner.js";

describe("deployment migrations", () => {
  test("completes the isolated migration cycle within the deployment budget", async () => {
    const result = await verifyMigrationCycle();
    expect(result.remaining).toBe(0);
    expect(result.upMs).toBeLessThan(5 * 60 * 1000);
  });
});
