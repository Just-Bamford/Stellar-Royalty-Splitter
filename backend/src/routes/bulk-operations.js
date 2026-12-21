import { Router } from "express";
import { requireAdminBearerToken } from "../middleware/admin-auth.js";
import { sendError } from "../error-response.js";
import { defaultOperationRegistry } from "../services/bulk-operations-registry.js";

/**
 * Progress and cancellation for bulk operations (#1635). Admin-only, because
 * any caller who can see an operation id could otherwise cancel another
 * user's run.
 */
export const bulkOperationsRouter = Router();

bulkOperationsRouter.use(requireAdminBearerToken);

bulkOperationsRouter.get("/:id", (req, res) => {
  const operation = defaultOperationRegistry.get(req.params.id);
  if (!operation) {
    return sendError(res, 404, "not_found", "Bulk operation not found");
  }
  return res.json({ success: true, data: operation });
});

bulkOperationsRouter.delete("/:id", (req, res) => {
  const result = defaultOperationRegistry.cancel(req.params.id);
  if (!result.found) {
    return sendError(res, 404, "not_found", "Bulk operation not found");
  }
  if (!result.cancelled) {
    return sendError(res, 409, "not_cancellable", `Operation is already ${result.status}`);
  }
  return res.status(202).json({ success: true, data: { id: req.params.id, status: "cancelling" } });
});
