/**
 * Account routes (#1634). All routes need an API key (req.user from attachRole).
 *
 *   PUT    /api/v1/accounts/me/password          set or change the account password
 *   GET    /api/v1/accounts/me/export            download account data before deleting
 *   DELETE /api/v1/accounts/me                   password + reason; opens a 24 h confirmation window
 *   POST   /api/v1/accounts/me/deletion/confirm  password; deletes the account once confirmed
 */

import { Router } from "express";
import { sendError } from "../error-response.js";
import * as accountRepo from "../database/account-deletion.js";
import { AccountError, createAccountService } from "../services/account-deletion.js";

export function createAccountsRouter({ service = createAccountService({ repo: accountRepo }) } = {}) {
  const router = Router();

  function requireUser(req, res) {
    if (!req.user?.id) {
      sendError(res, 401, "api_key_required", "An API key is required for account routes");
      return null;
    }
    return req.user.id;
  }

  function handle(fn, status = 200) {
    return async (req, res, next) => {
      const userId = requireUser(req, res);
      if (userId === null) return;
      try {
        const payload = await fn(userId, req);
        res.set("Cache-Control", "no-store");
        res.status(status).json(payload);
      } catch (err) {
        if (err instanceof AccountError) {
          return sendError(res, err.status, err.code, err.message);
        }
        next(err);
      }
    };
  }

  router.put(
    "/me/password",
    handle((userId, req) => service.setPassword(userId, req.body ?? {}))
  );

  router.get(
    "/me/export",
    handle((userId) => service.exportAccount(userId))
  );

  router.delete(
    "/me",
    handle((userId, req) => service.requestDeletion(userId, req.body ?? {}), 202)
  );

  router.post(
    "/me/deletion/confirm",
    handle((userId, req) => service.confirmDeletion(userId, req.body ?? {}))
  );

  return router;
}

export const accountsRouter = createAccountsRouter();
