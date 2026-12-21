/**
 * Soft-deleted data admin API (#1621).
 *
 *   GET  /admin/deleted                          resources that use soft deletes
 *   GET  /admin/deleted/:resource                deleted rows (?limit, ?offset)
 *   GET  /admin/deleted/:resource/:id/history    delete / restore / purge trail
 *   POST /admin/deleted/:resource/:id/restore    { reason? } — undo a delete
 *   POST /admin/deleted/purge                    run the retention purge now
 *
 * Rows stay restorable until they have been deleted for longer than
 * SOFT_DELETE_RETENTION_DAYS; the purge job then removes them for good.
 */
import { Router } from "express";
import { z } from "zod";
import logger from "../logger.js";
import { sendError } from "../error-response.js";
import { requireAdminBearerOrRole } from "../middleware/rbac.js";
import { getConfig } from "../config/index.js";
import {
  SOFT_DELETE_RESOURCES,
  getDeletionHistory,
  listDeletedRecords,
  purgeExpiredSoftDeletes,
  restoreRecord,
} from "../database/soft-delete.js";

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const restoreBody = z.object({ reason: z.string().trim().max(500).optional() });
const idParam = z.coerce.number().int().positive();

function actorOf(req) {
  return req.apiKeyId ? `api-key:${req.apiKeyId}` : req.role ? `role:${req.role}` : "admin-token";
}

const defaultOps = {
  listDeletedRecords,
  getDeletionHistory,
  restoreRecord,
  purgeExpiredSoftDeletes,
  retentionDays: () => getConfig("SOFT_DELETE_RETENTION_DAYS"),
};

export function createAdminDeletedRouter(ops = defaultOps) {
  const router = Router();
  router.use(requireAdminBearerOrRole("admin"));

  router.get("/", (_req, res) => {
    res.json({
      retentionDays: ops.retentionDays(),
      resources: Object.entries(SOFT_DELETE_RESOURCES).map(([name, { label }]) => ({ name, label })),
    });
  });

  // Registered before "/:resource" routes so "purge" is never read as a resource.
  router.post("/purge", (req, res) => {
    const result = ops.purgeExpiredSoftDeletes(ops.retentionDays(), { actor: actorOf(req) });
    logger.info("Soft-delete purge run", { actor: actorOf(req), ...result });
    res.json(result);
  });

  router.param("resource", (req, res, next, resource) => {
    if (!Object.prototype.hasOwnProperty.call(SOFT_DELETE_RESOURCES, resource)) {
      return sendError(res, 404, "unknown_resource", `Unknown resource: ${resource}`);
    }
    next();
  });

  router.get("/:resource", (req, res) => {
    const query = listQuery.safeParse(req.query);
    if (!query.success) return sendError(res, 400, "validation_error", "limit must be 1-200 and offset >= 0");
    const rows = ops.listDeletedRecords(req.params.resource, query.data);
    res.json({ resource: req.params.resource, items: rows, ...query.data });
  });

  router.get("/:resource/:id/history", (req, res) => {
    const id = idParam.safeParse(req.params.id);
    if (!id.success) return sendError(res, 400, "invalid_id", "id must be a positive integer");
    res.json({ resource: req.params.resource, id: id.data, history: ops.getDeletionHistory(req.params.resource, id.data) });
  });

  router.post("/:resource/:id/restore", (req, res) => {
    const id = idParam.safeParse(req.params.id);
    if (!id.success) return sendError(res, 400, "invalid_id", "id must be a positive integer");
    const body = restoreBody.safeParse(req.body ?? {});
    if (!body.success) return sendError(res, 400, "validation_error", "Body must be { reason? }");
    const restored = ops.restoreRecord(req.params.resource, id.data, { actor: actorOf(req), reason: body.data.reason });
    if (!restored) {
      return sendError(res, 404, "not_found", "No deleted record with that id (it may be live already or purged)");
    }
    logger.info("Soft-deleted record restored", { resource: req.params.resource, id: id.data, actor: actorOf(req) });
    res.json({ resource: req.params.resource, id: id.data, restored: true });
  });

  return router;
}
