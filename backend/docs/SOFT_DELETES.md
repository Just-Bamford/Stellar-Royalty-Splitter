# Soft deletes

Deleting a royalty split template, a distribution schedule or a payment schedule no longer removes the row. The row is marked with `deletedAt`, `deletedBy` and `deleteReason`, and:

- **Normal queries skip it.** Every list, get, count, update and scheduler query for these tables filters on `deletedAt IS NULL`, so a deleted schedule never runs and never shows up in the app.
- **Admins can see and restore it** through the admin API below.
- **Every delete, restore and purge is recorded** in `deletion_log` with the resource, record id, actor, reason and time.
- **It is removed for good only after the retention period.** A daily job (and `POST /admin/deleted/purge`) permanently deletes rows that have been soft-deleted for longer than `SOFT_DELETE_RETENTION_DAYS` (default 30, minimum 30, changeable at runtime; see `CONFIGURATION.md`).

Delete endpoints accept an optional `reason` (in the JSON body or the query string), which is stored with the record and in the trail.

## Admin API

All endpoints need an admin bearer token or an admin role.

| Method and path | What it does |
| --- | --- |
| `GET /admin/deleted` | Resources that use soft deletes, and the current retention period |
| `GET /admin/deleted/:resource?limit=&offset=` | Deleted rows of `templates`, `distribution-schedules` or `payment-schedules`, most recently deleted first |
| `GET /admin/deleted/:resource/:id/history` | Delete, restore and purge history of one record |
| `POST /admin/deleted/:resource/:id/restore` | Restores a deleted row; body `{ "reason": "..." }` is optional. 404 if the row is not deleted (or already purged) |
| `POST /admin/deleted/purge` | Runs the retention purge now |

## Schema

Migration 30 adds `deletedAt`, `deletedBy` and `deleteReason` (plus an index on `deletedAt`) to each of these tables that exists, and creates `deletion_log`. It checks each table and column first, so it is safe on databases where a table has not been created yet.
