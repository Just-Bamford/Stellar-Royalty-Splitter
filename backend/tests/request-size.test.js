// Request body size limits (#1626).
//
//   ✓ Default JSON limit is 1 MB; upload (non-JSON) limit is 100 MB
//   ✓ A body exactly at the limit is accepted; one byte over gets 413
//   ✓ 413 uses code "payload_too_large" and names the limit
//   ✓ Limits are configurable (bytes or "1mb"-style sizes)
//   ✓ multer upload-size errors map to 413

import { jest, describe, test, expect } from "@jest/globals";
import request from "supertest";

await jest.unstable_mockModule("../src/logger.js", () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  resolveLevel: () => "info",
  VALID_LEVELS: ["error", "warn", "info", "debug"],
}));

const {
  createBodySizeLimiters,
  parseByteSize,
  formatByteSize,
  payloadTooLargeMessage,
  DEFAULT_JSON_LIMIT_BYTES,
  DEFAULT_UPLOAD_LIMIT_BYTES,
  MAX_JSON_BYTES,
  MAX_MULTIPART_BYTES,
} = await import("../src/body-size-limit.js");
const { errorHandler } = await import("../src/error-response.js");
const express = (await import("express")).default;

const MB = 1024 * 1024;

function buildApp(options) {
  const app = express();
  app.use(...createBodySizeLimiters(options));
  app.post("/echo", (req, res) => {
    res.json({ ok: true, rawBodyType: typeof req.rawBody });
  });
  app.post("/upload", (req, res) => {
    let received = 0;
    req.on("data", (c) => (received += c.length));
    req.on("end", () => {
      if (!res.headersSent) res.json({ ok: true, received });
    });
  });
  return app;
}

/** A JSON document of exactly `size` bytes: {"p":"xxxx..."} */
function jsonOfSize(size) {
  const overhead = JSON.stringify({ p: "" }).length;
  return JSON.stringify({ p: "x".repeat(size - overhead) });
}

describe("default limits (#1626)", () => {
  test("JSON defaults to 1 MB and uploads to 100 MB", () => {
    expect(DEFAULT_JSON_LIMIT_BYTES).toBe(1 * MB);
    expect(DEFAULT_UPLOAD_LIMIT_BYTES).toBe(100 * MB);
    // No env overrides in the test environment.
    expect(MAX_JSON_BYTES).toBe(1 * MB);
    expect(MAX_MULTIPART_BYTES).toBe(100 * MB);
  });

  test("the 413 message names the limit", () => {
    expect(payloadTooLargeMessage(1 * MB)).toBe("Payload size exceeds 1 MB limit");
    expect(payloadTooLargeMessage(100 * MB)).toBe("Payload size exceeds 100 MB limit");
    expect(formatByteSize(10 * 1024)).toBe("10 KB");
    expect(formatByteSize(512)).toBe("512 bytes");
  });
});

describe("JSON body limit enforced by middleware (#1626)", () => {
  const app = buildApp();

  test("accepts a body exactly at 1 MB", async () => {
    const body = jsonOfSize(1 * MB);
    expect(Buffer.byteLength(body)).toBe(1 * MB);
    const res = await request(app).post("/echo").set("Content-Type", "application/json").send(body);
    expect(res.status).toBe(200);
  });

  test("rejects a body one byte over 1 MB with 413 payload_too_large", async () => {
    const body = jsonOfSize(1 * MB + 1);
    const res = await request(app).post("/echo").set("Content-Type", "application/json").send(body);
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({
      code: "payload_too_large",
      message: "Payload size exceeds 1 MB limit",
      limit: 1 * MB,
    });
  });

  test("keeps a caller-supplied verify hook (raw body for webhook signatures)", async () => {
    const withVerify = buildApp({
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString("utf8");
      },
    });
    const res = await request(withVerify).post("/echo").send({ a: 1 });
    expect(res.body).toEqual({ ok: true, rawBodyType: "string" });
  });
});

describe("upload (non-JSON) body limit (#1626)", () => {
  test("is separate from and larger than the JSON limit", async () => {
    const app = buildApp({ jsonLimit: 1024, multipartLimit: 4096 });
    const ok = await request(app).post("/upload").set("Content-Type", "application/octet-stream").send(Buffer.alloc(4096, 1));
    expect(ok.status).toBe(200);
    expect(ok.body.received).toBe(4096);

    const over = await request(app).post("/upload").set("Content-Type", "application/octet-stream").send(Buffer.alloc(4097, 1));
    expect(over.status).toBe(413);
    expect(over.body).toMatchObject({ code: "payload_too_large", message: "Payload size exceeds 4 KB limit", limit: 4096 });
  });
});

describe("configuration (#1626)", () => {
  test("parses byte counts and sizes with units", () => {
    expect(parseByteSize("1048576", 0)).toBe(1 * MB);
    expect(parseByteSize("1mb", 0)).toBe(1 * MB);
    expect(parseByteSize("10kb", 0)).toBe(10 * 1024);
    expect(parseByteSize("100 MB", 0)).toBe(100 * MB);
    expect(parseByteSize(2048, 0)).toBe(2048);
  });

  test("falls back to the default for missing or invalid values", () => {
    for (const bad of [undefined, null, "", "lots", "-5", "0", 0, Number.NaN]) {
      expect(parseByteSize(bad, 123)).toBe(123);
    }
  });
});

describe("upload routes' own file-size limits (#1626)", () => {
  test("a multer LIMIT_FILE_SIZE error becomes 413 payload_too_large", async () => {
    const app = express();
    app.post("/file", (_req, _res, next) => {
      const err = new Error("File too large");
      err.name = "MulterError";
      err.code = "LIMIT_FILE_SIZE";
      next(err);
    });
    app.use(errorHandler);
    const res = await request(app).post("/file");
    expect(res.status).toBe(413);
    expect(res.body.code).toBe("payload_too_large");
  });
});
