import { jest, describe, test, expect, beforeEach } from "@jest/globals";
import express from "express";
import request from "supertest";
import { notFoundHandler, errorHandler } from "../src/error-response.js";

// Mock better-sqlite3 is provided by __mocks__/better-sqlite3.js (jest
// moduleNameMapper in package.json).  The mock returns a no-op db so the
// database layer does not touch the filesystem.

// Mock the database/contracts.js functions so the route is tested in
// isolation without a real SQLite database.
const createContract = jest.fn();
const getContractById = jest.fn();
const updateContractRoyaltyType = jest.fn();

await jest.unstable_mockModule("../src/database/contracts.js", () => ({
  createContract,
  getContractById,
  updateContractRoyaltyType,
}));

const { contractsRouter } = await import("../src/routes/contracts.js");
const { ROYALTY_TYPES } = await import("../src/constants.js");

const app = express();
app.use(express.json());
app.use("/api/v1/contracts", contractsRouter);
app.use(notFoundHandler);
app.use(errorHandler);

// ── helpers ───────────────────────────────────────────────────────────────────

function makeContract(royaltyType) {
  return {
    id: 1,
    name: "Test Contract",
    royaltyType,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  };
}

// ── POST /api/v1/contracts ────────────────────────────────────────────────────

describe("POST /api/v1/contracts", () => {
  beforeEach(() => jest.clearAllMocks());

  // One success test per valid royalty type (acceptance criterion)
  test('201 when royaltyType is "fixed"', async () => {
    createContract.mockReturnValue(makeContract("fixed"));

    const res = await request(app)
      .post("/api/v1/contracts")
      .send({ name: "Test Contract", royaltyType: "fixed" });

    expect(res.status).toBe(201);
    expect(res.body.royaltyType).toBe("fixed");
    expect(createContract).toHaveBeenCalledWith({ name: "Test Contract", royaltyType: "fixed" });
  });

  test('201 when royaltyType is "tiered"', async () => {
    createContract.mockReturnValue(makeContract("tiered"));

    const res = await request(app)
      .post("/api/v1/contracts")
      .send({ name: "Test Contract", royaltyType: "tiered" });

    expect(res.status).toBe(201);
    expect(res.body.royaltyType).toBe("tiered");
    expect(createContract).toHaveBeenCalledWith({ name: "Test Contract", royaltyType: "tiered" });
  });

  test('201 when royaltyType is "dynamic"', async () => {
    createContract.mockReturnValue(makeContract("dynamic"));

    const res = await request(app)
      .post("/api/v1/contracts")
      .send({ name: "Test Contract", royaltyType: "dynamic" });

    expect(res.status).toBe(201);
    expect(res.body.royaltyType).toBe("dynamic");
    expect(createContract).toHaveBeenCalledWith({ name: "Test Contract", royaltyType: "dynamic" });
  });

  test("400 invalid_royalty_type for an unknown type", async () => {
    const res = await request(app)
      .post("/api/v1/contracts")
      .send({ name: "Test Contract", royaltyType: "unknown" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_royalty_type");
    // Response must list the valid types
    expect(res.body.validTypes).toEqual(ROYALTY_TYPES);
    expect(createContract).not.toHaveBeenCalled();
  });

  test("400 invalid_royalty_type when royaltyType is missing", async () => {
    const res = await request(app)
      .post("/api/v1/contracts")
      .send({ name: "Test Contract" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_royalty_type");
    expect(res.body.validTypes).toEqual(ROYALTY_TYPES);
    expect(createContract).not.toHaveBeenCalled();
  });

  test("400 invalid_royalty_type for empty string", async () => {
    const res = await request(app)
      .post("/api/v1/contracts")
      .send({ name: "Test Contract", royaltyType: "" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_royalty_type");
    expect(res.body.validTypes).toEqual(ROYALTY_TYPES);
  });

  test("400 validation_failed when name is missing", async () => {
    const res = await request(app)
      .post("/api/v1/contracts")
      .send({ royaltyType: "fixed" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("validation_failed");
    expect(createContract).not.toHaveBeenCalled();
  });
});

// ── PATCH /api/v1/contracts/:id — update path guard ──────────────────────────

describe("PATCH /api/v1/contracts/:id", () => {
  beforeEach(() => jest.clearAllMocks());

  test("200 when royaltyType is updated to a valid value", async () => {
    getContractById.mockReturnValue(makeContract("fixed"));
    updateContractRoyaltyType.mockReturnValue(makeContract("tiered"));

    const res = await request(app)
      .patch("/api/v1/contracts/1")
      .send({ royaltyType: "tiered" });

    expect(res.status).toBe(200);
    expect(res.body.royaltyType).toBe("tiered");
    expect(updateContractRoyaltyType).toHaveBeenCalledWith(1, "tiered");
  });

  test("400 invalid_royalty_type when updating to an invalid value", async () => {
    getContractById.mockReturnValue(makeContract("fixed"));

    const res = await request(app)
      .patch("/api/v1/contracts/1")
      .send({ royaltyType: "bogus" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("invalid_royalty_type");
    expect(res.body.validTypes).toEqual(ROYALTY_TYPES);
    expect(updateContractRoyaltyType).not.toHaveBeenCalled();
  });

  test("404 when contract does not exist", async () => {
    getContractById.mockReturnValue(undefined);

    const res = await request(app)
      .patch("/api/v1/contracts/999")
      .send({ royaltyType: "fixed" });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("not_found");
  });
});
