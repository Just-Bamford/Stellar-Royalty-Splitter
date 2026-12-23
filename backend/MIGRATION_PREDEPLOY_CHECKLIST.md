# Migration pre-deployment checklist

Run every migration against a disposable production-like copy before deployment. The migration runner records deployment migrations separately from the application schema history so the check is repeatable and reversible.

```bash
cd backend
npm ci
DATABASE_PATH=/path/to/staging-copy.db npm run migrate:up
DATABASE_PATH=/path/to/staging-copy.db npm run migrate:down
DATABASE_PATH=/path/to/staging-copy.db npm run migrate:up
npm run migrate:verify
```

The verification command runs the migration cycle against an isolated SQLite database and reports the `up()` duration. Migration `up()` work must remain under five minutes on a representative large dataset. Capture the duration from a staging copy and attach it to the deployment record; for large tables, use additive indexes or other non-blocking SQLite-compatible changes and avoid table rewrites during request traffic.

Before release, confirm that row counts, foreign keys, indexes, and application queries match the pre-migration baseline. A rollback is performed with `migrate:down` only after traffic is drained or routed to the previous application version. Prefer backward-compatible expand/contract changes: deploy additive schema first, deploy code that reads the new shape, backfill asynchronously, then remove obsolete columns in a later release.

The deployment owner must verify that the migration completes successfully, the rollback removes only the intended objects, and a second `migrate:up` is idempotent. Do not edit a migration after it has been applied in a shared environment; add a new migration instead.
