/**
 * Runtime configuration admin API (#1618).
 *
 *   GET    /admin/config        every option with its effective value and source
 *   PUT    /admin/config/:key   { value, reason? } — override a runtime option
 *   DELETE /admin/config/:key   { reason? }        — remove the override
 *
 * Only options marked `runtime` in the schema can be changed here; they take
 * effect on the next request. Environment variables still take precedence, so
 * the response says when an override is shadowed by the environment. Secrets
 * are never returned. Every change is recorded in app_config_history.
 */
import { Router } from "express";
import { z } from "zod";
import logger from "../logger.js";
import { sendError } from "../error-response.js";
import { requireAdminBearerOrRole } from "../middleware/rbac.js";
import { ConfigValidationError, getConfigManager } from "../config/index.js";

const changeSchema = z.object({
  value: z.union([z.string(), z.number(), z.boolean()]),
  reason: z.string().trim().max(500).optional(),
});
const removeSchema = z.object({ reason: z.string().trim().max(500).optional() });

/** Who made the change, for the history table. */
function actorOf(req) {
  return req.apiKeyId ? `api-key:${req.apiKeyId}` : req.role ? `role:${req.role}` : "admin-token";
}

export function createAdminConfigRouter(manager = getConfigManager()) {
  const router = Router();
  router.use(requireAdminBearerOrRole("admin"));

  router.get("/", (_req, res) => {
    res.json({
      precedence: ["env", "database", "file", "default"],
      options: manager.describe(),
    });
  });

  router.put("/:key", (req, res) => {
    const body = changeSchema.safeParse(req.body ?? {});
    if (!body.success) {
      return sendError(res, 400, "validation_error", "Body must be { value, reason? }");
    }
    try {
      const result = manager.setOverride(req.params.key, body.data.value, {
        actor: actorOf(req),
        reason: body.data.reason,
      });
      logger.info("Runtime configuration changed", { key: req.params.key, actor: actorOf(req) });
      return res.json(result);
    } catch (err) {
      if (err instanceof ConfigValidationError) {
        return sendError(res, 400, "invalid_configuration", err.errors.join("; "));
      }
      throw err;
    }
  });

  router.delete("/:key", (req, res) => {
    const body = removeSchema.safeParse(req.body ?? {});
    if (!body.success) {
      return sendError(res, 400, "validation_error", "Body must be { reason? }");
    }
    try {
      const result = manager.clearOverride(req.params.key, { actor: actorOf(req), reason: body.data.reason });
      logger.info("Runtime configuration override removed", { key: req.params.key, actor: actorOf(req) });
      return res.json(result);
    } catch (err) {
      if (err instanceof ConfigValidationError) {
        return sendError(res, 400, "invalid_configuration", err.errors.join("; "));
      }
      throw err;
    }
  });

  return router;
}
