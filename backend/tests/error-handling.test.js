import { describe, test, expect, jest } from "@jest/globals";
import { buildErrorPayload, sendError, errorHandler } from "../src/error-response.js";

function mockResponse() {
  return {
    status: jest.fn(function status() { return this; }),
    json: jest.fn(function json() { return this; }),
  };
}

describe("safe error handling", () => {
  test("database errors become generic server_error responses", () => {
    const payload = buildErrorPayload(
      500,
      "database_error",
      "SQLITE_ERROR: no such column walletAddress",
    );

    expect(payload).toEqual(expect.objectContaining({
      success: false,
      code: "server_error",
      message: "Internal server error",
      error: "Internal server error",
    }));
    expect(JSON.stringify(payload)).not.toMatch(/SQLITE|column|walletAddress|at /);
  });

  test("file errors become generic server_error responses", () => {
    const res = mockResponse();
    sendError(
      res,
      500,
      "file_error",
      "ENOENT: /srv/app/uploads/secrets.csv",
    );

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      success: false,
      code: "server_error",
      message: "Internal server error",
    }));
  });

  test("central error handler never returns paths, SQL, or stacks", () => {
    const res = mockResponse();
    const err = new Error("SELECT * FROM users; at C:\\app\\database.js");
    err.status = 500;
    err.code = "database_error";

    errorHandler(err, {}, res, jest.fn());

    const payload = res.json.mock.calls[0][0];
    expect(payload.success).toBe(false);
    expect(payload.code).toBe("server_error");
    expect(JSON.stringify(payload)).not.toMatch(/SELECT|FROM users|C:\\\\app|at /);
  });
});
