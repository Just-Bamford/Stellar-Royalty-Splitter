/**
 * OpenAPI spec tests (#1604).
 *
 * - the published spec is structurally valid and openapi.yaml is current;
 * - every route mounted by src/index.js is documented;
 * - documented rate limits / auth / error codes match the implementation;
 * - real responses from the routers validate against the documented schemas.
 */
import { jest, describe, test, expect, beforeAll } from "@jest/globals";
import express from "express";
import request from "supertest";
import rateLimit from "express-rate-limit";
import { readFileSync } from "node:fs";

await jest.unstable_mockModule("../src/database/webhooks.js", () => ({
  registerWebhook: jest.fn(() => 7),
  listWebhooks: jest.fn(() => []),
  deleteWebhook: jest.fn(() => true),
  getWebhookById: jest.fn(() => null),
  listWebhooksForEvent: jest.fn(() => []),
  updateWebhookEvents: jest.fn(() => false),
  rotateWebhookSecret: jest.fn(() => false),
  updateWebhookRetryState: jest.fn(() => false),
  updateWebhookRetryStateWithPayload: jest.fn(() => false),
  getWebhooksDueForRetry: jest.fn(() => []),
  resetWebhookRetryCount: jest.fn(() => false),
  moveToDlq: jest.fn(() => null),
  serializeEvents: jest.fn(() => null),
  parseEvents: jest.fn(() => null),
  recordDelivery: jest.fn(() => null),
  updateDelivery: jest.fn(() => false),
  listDeliveries: jest.fn(() => []),
  countDeliveries: jest.fn(() => 0),
  getDeliveryStats: jest.fn(() => ({ total: 0, delivered: 0, failed: 0, pending: 0, exhausted: 0 })),
}));
await jest.unstable_mockModule("../src/database/index.js", () => ({
  initializeDatabase: jest.fn(),
  getMigrationVersion: jest.fn(() => 3),
}));

const { buildOpenApiSpec, absolutePath } = await import("../src/openapi/build-spec.js");
const { validateOpenApiSpec } = await import("../src/openapi/validate-spec.js");
const { collectMountedRoutes } = await import("../src/openapi/route-inventory.js");
const { validateAgainstSchema, responseSchema, toYaml } = await import("../src/openapi/schema-tools.js");
const { getRateLimitConfig } = await import("../src/rate-limit-config.js");
const { sendError, notFoundHandler, buildErrorPayload } = await import("../src/error-response.js");
const { docsRouter } = await import("../src/routes/docs.js");
const { default: webhooksRouter } = await import("../src/routes/webhooks.js");

const VALID_CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const METHODS = ["get", "post", "put", "patch", "delete"];

let spec;
beforeAll(() => {
  spec = buildOpenApiSpec({ env: {} });
});

function expectMatches(path, method, status, body) {
  const schema = responseSchema(spec, path, method, status);
  expect(schema).not.toBeNull();
  expect(validateAgainstSchema(spec, schema, body)).toEqual([]);
}

describe("spec structure", () => {
  test("passes structural validation", () => {
    expect(validateOpenApiSpec(spec)).toEqual([]);
  });

  test("committed openapi.yaml is in sync with the generated spec", () => {
    const committed = readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8");
    expect(committed.endsWith(`${toYaml(spec)}\n`)).toBe(true);
  });

  test("every operation documents a request example and the standard error responses", () => {
    for (const [p, item] of Object.entries(spec.paths)) {
      for (const m of METHODS) {
        const op = item[m];
        if (!op) continue;
        expect(op["x-codeSamples"][0].source).toContain(`curl -X ${m.toUpperCase()}`);
        expect(op.responses["500"]).toBeDefined();
        expect(op.responses["503"]).toBeDefined();
      }
    }
  });
});

describe("endpoint coverage", () => {
  test("every route mounted by src/index.js is documented", () => {
    const documented = new Set();
    for (const [p, item] of Object.entries(spec.paths)) {
      for (const m of METHODS) {
        if (!item[m]) continue;
        documented.add(`${m} ${absolutePath(p, item)}`);
        for (const alias of item[m]["x-aliases"] ?? []) documented.add(`${m} ${alias}`);
      }
    }
    const missing = collectMountedRoutes()
      .map((r) => `${r.method} ${r.path}`)
      .filter((k) => !documented.has(k));
    expect(missing).toEqual([]);
  });

  test("core routes are discovered by the inventory", () => {
    const keys = new Set(collectMountedRoutes().map((r) => `${r.method} ${r.path}`));
    for (const k of [
      "post /api/v1/initialize",
      "post /api/v1/distribute",
      "get /api/v1/version",
      "post /api/v1/webhooks/{contractId}",
      "get /api/docs/json",
      "get /admin/key-status",
    ]) {
      expect(keys.has(k)).toBe(true);
    }
  });

  test("the stale POST /webhooks entry is gone and the real path is documented", () => {
    expect(spec.paths["/webhooks"]).toBeUndefined();
    expect(spec.paths["/webhooks/{contractId}"].post.requestBody).toBeDefined();
  });
});

describe("authentication, rate limits, error codes", () => {
  test("documents both auth schemes", () => {
    expect(spec.components.securitySchemes.ApiKeyAuth).toMatchObject({ type: "apiKey", in: "header", name: "x-api-key" });
    expect(spec.components.securitySchemes.BearerAuth).toMatchObject({ type: "http", scheme: "bearer" });
    expect(spec.info.description).toContain("## Authentication");
  });

  test("documented rate limits equal the enforced defaults", () => {
    const limits = getRateLimitConfig({});
    const doc = spec["x-rate-limits"];
    expect(doc.general.anonymousMax).toBe(limits.general.anonymousMax);
    expect(doc.general.authenticatedMax).toBe(limits.general.authenticatedMax);
    expect(doc.write.max).toBe(limits.write.max);
    expect(doc.read.max).toBe(limits.read.max);
    expect(doc.simulate.max).toBe(limits.simulate.max);
    expect(doc.admin.max).toBe(limits.admin.max);
    expect(doc.general).toMatchObject({ anonymousMax: 100, authenticatedMax: 1000, windowSeconds: 60 });
  });

  test("rate limits follow environment overrides", () => {
    const custom = buildOpenApiSpec({ env: { RATE_LIMIT_MAX: "42", RATE_LIMIT_WRITE_MAX: "3" } });
    expect(custom["x-rate-limits"].general.anonymousMax).toBe(42);
    expect(custom.paths["/initialize"].post["x-rate-limit"]).toEqual(
      expect.arrayContaining([expect.stringContaining("write: 3 req/60s")])
    );
  });

  test("write-limited and admin-limited routes are labelled with their tier", () => {
    expect(spec.paths["/distribute"].post["x-rate-limit"].join(" ")).toContain("write:");
    expect(spec.paths["/simulate"].post["x-rate-limit"].join(" ")).toContain("simulate:");
    expect(spec.paths["/key-status"].get["x-rate-limit"].join(" ")).toContain("admin:");
  });

  test("error-code catalogue covers stable codes and codes used in route handlers", () => {
    const codes = new Map(spec["x-error-codes"].map((c) => [c.code, c]));
    for (const code of ["validation_failed", "not_found", "too_many_requests", "request_timeout", "already_initialized"]) {
      expect(codes.get(code)?.stable).toBe(true);
      expect(codes.get(code).meaning.length).toBeGreaterThan(5);
    }
    expect(codes.get("too_many_requests").retryable).toBe(true);
    // A non-stable code discovered from a route handler.
    expect(codes.has("dispute_not_found")).toBe(true);
  });
});

describe("real responses match the documented schemas", () => {
  test("GET /webhooks/events", async () => {
    const app = express();
    app.use("/api/v1", webhooksRouter);
    const res = await request(app).get("/api/v1/webhooks/events");
    expect(res.status).toBe(200);
    expectMatches("/webhooks/events", "get", 200, res.body);
  });

  test("standard error body (404 handler) matches the Error schema", async () => {
    const app = express();
    app.use(notFoundHandler);
    const res = await request(app).get("/api/v1/does-not-exist");
    expect(res.status).toBe(404);
    expectMatches("/version", "get", 500, buildErrorPayload(500, "internal_server_error", "boom"));
    expect(validateAgainstSchema(spec, { $ref: "#/components/schemas/Error" }, res.body)).toEqual([]);
  });

  test("validation error from a real router matches the documented 400", async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/v1", webhooksRouter);
    const res = await request(app)
      .post(`/api/v1/webhooks/${VALID_CONTRACT}`)
      .send({ url: "http://insecure.example.com/hook" });
    expect(res.status).toBe(400);
    expectMatches("/webhooks/{contractId}", "post", 400, res.body);
  });

  test("successful webhook registration matches the documented 201 body", async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/v1", webhooksRouter);
    const res = await request(app)
      .post(`/api/v1/webhooks/${VALID_CONTRACT}`)
      .send({ url: "https://example.com/hook" });
    expect(res.status).toBe(201);
    expectMatches("/webhooks/{contractId}", "post", 201, res.body);
  });

  test("429 from the configured limiter matches the documented response and headers", async () => {
    const app = express();
    app.use(
      rateLimit({
        windowMs: 60_000,
        max: 1,
        standardHeaders: true,
        legacyHeaders: false,
        handler: (_req, res) => {
          res.set("Retry-After", "60");
          sendError(res, 429, "too_many_requests", "Too many requests, please try again later.");
        },
      })
    );
    app.get("/api/v1/version", (_req, res) => res.json({ ok: true }));
    await request(app).get("/api/v1/version");
    const res = await request(app).get("/api/v1/version");
    expect(res.status).toBe(429);
    expect(validateAgainstSchema(spec, { $ref: "#/components/schemas/Error" }, res.body)).toEqual([]);
    expect(res.headers["retry-after"]).toBe("60");
    const documentedHeaders = Object.keys(spec.components.responses.TooManyRequests.headers).map((h) => h.toLowerCase());
    for (const h of documentedHeaders) expect(res.headers[h]).toBeDefined();
  });
});

describe("docs endpoints", () => {
  const app = express();
  app.use("/api/docs", docsRouter);

  test("GET /api/docs serves Swagger UI (not a stub) with a CSP that allows its assets", async () => {
    const res = await request(app).get("/api/docs");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.text).toContain("swagger-ui-bundle.js");
    expect(res.text).not.toContain("API documentation (stub)");
    const csp = res.headers["content-security-policy"];
    const nonce = csp.match(/'nonce-([^']+)'/)[1];
    expect(csp).toContain("https://unpkg.com");
    expect(res.text).toContain(`nonce="${nonce}"`);
  });

  test("does not pre-authorise with a key unless API_DOCS_SANDBOX_KEY is set", async () => {
    delete process.env.API_DOCS_SANDBOX_KEY;
    const res = await request(app).get("/api/docs");
    expect(res.text).toContain("var sandboxKey = null");
  });

  test("GET /api/docs/json and /yaml serve the built spec", async () => {
    const json = await request(app).get("/api/docs/json");
    expect(json.status).toBe(200);
    expect(json.body.openapi).toBe("3.0.3");
    expect(json.body["x-route-coverage"].mountedOperations).toBeGreaterThan(100);
    const yaml = await request(app).get("/api/docs/yaml");
    expect(yaml.status).toBe(200);
    expect(yaml.text).toContain('openapi: "3.0.3"');
  });
});
