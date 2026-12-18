import { Router } from "express";
import { ROYALTY_TYPES } from "../constants.js";
import { sendError } from "../error-response.js";
import { createContract, updateContractRoyaltyType, getContractById } from "../database/contracts.js";

export const contractsRouter = Router();

/**
 * POST /api/v1/contracts
 * Create a new contract record.
 *
 * Body: { name: string, royaltyType: "fixed" | "tiered" | "dynamic" }
 * Success: 201 { id, name, royaltyType, createdAt, updatedAt }
 * Error:   400 invalid_royalty_type when royaltyType is not in ROYALTY_TYPES
 */
contractsRouter.post("/", (req, res) => {
  const { name, royaltyType } = req.body ?? {};

  if (!name || typeof name !== "string" || name.trim() === "") {
    return sendError(res, 400, "validation_failed", "name is required");
  }

  if (!ROYALTY_TYPES.includes(royaltyType)) {
    return sendError(res, 400, "invalid_royalty_type", "Invalid royalty type", {
      validTypes: ROYALTY_TYPES,
    });
  }

  const contract = createContract({ name: name.trim(), royaltyType });
  return res.status(201).json(contract);
});

/**
 * PATCH /api/v1/contracts/:id
 * Update a contract's royaltyType.
 *
 * Body: { royaltyType: "fixed" | "tiered" | "dynamic" }
 * Success: 200 { id, name, royaltyType, createdAt, updatedAt }
 * Error:   400 invalid_royalty_type  — value not in ROYALTY_TYPES
 *           404 not_found            — no contract with that id
 */
contractsRouter.patch("/:id", (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id) || id <= 0) {
    return sendError(res, 400, "validation_failed", "id must be a positive integer");
  }

  const existing = getContractById(id);
  if (!existing) {
    return sendError(res, 404, "not_found", `Contract ${id} not found`);
  }

  const { royaltyType } = req.body ?? {};
  if (!ROYALTY_TYPES.includes(royaltyType)) {
    return sendError(res, 400, "invalid_royalty_type", "Invalid royalty type", {
      validTypes: ROYALTY_TYPES,
    });
  }

  const updated = updateContractRoyaltyType(id, royaltyType);
  return res.json(updated);
});
