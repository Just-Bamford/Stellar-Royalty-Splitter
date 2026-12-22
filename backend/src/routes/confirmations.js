/**
 * Confirmation links for sensitive operations (#1630).
 *
 * GET  /api/v1/confirmations/:token/confirm — opened from the email; shows a page
 * POST /api/v1/confirmations/:token/confirm — same, as JSON for API clients
 */

import { Router } from "express";
import { ConfirmationError, getSensitiveConfirmationService } from "../services/sensitive-confirmation.js";

export const confirmationsRouter = Router();

function page(title, body) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>` +
    `<body><h1>${title}</h1><p>${body}</p></body></html>`;
}

async function confirm(req) {
  const svc = await getSensitiveConfirmationService();
  return svc.confirm(req.params.token);
}

confirmationsRouter.get("/:token/confirm", async (req, res, next) => {
  try {
    await confirm(req);
    res
      .status(200)
      .type("html")
      .send(page("Operation confirmed", "You can now return to the app and complete the operation. The confirmation can be used once."));
  } catch (err) {
    if (err instanceof ConfirmationError) {
      return res.status(err.status).type("html").send(page("Confirmation failed", err.message));
    }
    next(err);
  }
});

confirmationsRouter.post("/:token/confirm", async (req, res, next) => {
  try {
    res.json({ confirmed: true, ...(await confirm(req)) });
  } catch (err) {
    if (err instanceof ConfirmationError) {
      return res.status(err.status).json({ error: err.code, message: err.message });
    }
    next(err);
  }
});
