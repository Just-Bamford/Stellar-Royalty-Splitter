/**
 * Builds the published OpenAPI document (#1604).
 *
 * Starts from the hand-maintained spec in src/swagger.js and:
 *   1. adds every route actually mounted by src/index.js that the hand-written
 *      spec does not cover (marked `x-generated: true`), so no endpoint is
 *      undocumented;
 *   2. documents authentication, rate limits (read from src/rate-limit-config.js,
 *      the same module the limiters use) and the error-code catalogue (scanned
 *      from sendError(...) calls in src/);
 *   3. normalises every operation: operationId, declared path parameters, the
 *      standard error responses, generated request/response examples, a curl
 *      sample, and the rate-limit tiers that apply.
 *
 * Served at GET /api/docs/json and written to backend/openapi.yaml by
 * `npm run generate-docs`.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApiSpec } from "../swagger.js";
import { getRateLimitConfig, LIMITER_TIERS } from "../rate-limit-config.js";
import { defaultErrorCodes, retryableErrorCodes } from "../error-codes.js";
import { collectMountedRoutes, collectLimiterMounts } from "./route-inventory.js";
import { exampleFromSchema } from "./schema-tools.js";

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_SERVER = "/api/v1";
const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];

/** Descriptions for the stable, documented codes (mirrors backend/API.md). */
const STABLE_ERROR_CODES = {
  validation_failed: "Request body/query failed schema or manual validation. `details` lists each issue.",
  bad_request: "Generic malformed request (fallback for unlisted 400s).",
  request_too_complex: "Request body exceeds REQUEST_COMPLEXITY_LIMIT. Includes `complexity_score` and `limit`.",
  invalid_contract_id: "`contractId` is not a valid `C...` Soroban contract address.",
  invalid_stellar_address: "A wallet address is not a valid `G...` Stellar address.",
  invalid_query_parameter: "A query parameter (e.g. `limit`/`offset`) failed validation.",
  unauthorized: "Missing or invalid authentication.",
  forbidden: "Authenticated but not permitted (RBAC role too low).",
  not_found: "Resource or route does not exist.",
  already_initialized: "`initialize` called on a contract that is already initialized.",
  conflict: "Generic conflict (fallback for unlisted 409s).",
  payload_too_large: "Request body (or a specific field) exceeds its size limit.",
  unsupported_media_type: "POST without `Content-Type: application/json`.",
  contract_simulation_failed: "Soroban simulation of a contract read/call failed.",
  too_many_requests: "A rate limit was exceeded. Honour `Retry-After`.",
  internal_server_error: "Unexpected server-side failure. Details are logged, never returned.",
  service_unavailable: "A downstream dependency (e.g. Soroban RPC) is unavailable.",
  request_timeout: "The request exceeded REQUEST_TIMEOUT_MS (returned as 503).",
};

const STANDARD_RESPONSES = {
  BadRequest: [400, "validation_failed", "contributorAddress must be a valid Stellar address", {
    details: [{ field: "contributorAddress", message: "contributorAddress must be a valid Stellar address" }],
  }],
  Unauthorized: [401, "unauthorized", "Missing or invalid API key"],
  Forbidden: [403, "forbidden", "This action requires the admin role"],
  NotFound: [404, "not_found", "No route matches GET /api/v1/unknown"],
  Conflict: [409, "conflict", "Resource already exists"],
  PayloadTooLarge: [413, "payload_too_large", "Payload too large"],
  UnsupportedMediaType: [415, "unsupported_media_type", "Content-Type must be application/json"],
  TooManyRequests: [429, "too_many_requests", "Too many requests, please try again later."],
  InternalServerError: [500, "internal_server_error", "Internal server error"],
  ServiceUnavailable: [503, "service_unavailable", "Request timed out. Please try again later."],
};
const STATUS_TO_RESPONSE = Object.fromEntries(Object.entries(STANDARD_RESPONSES).map(([name, [status]]) => [status, name]));

function errorExample(status, code, message, extra = {}) {
  const retryable = retryableErrorCodes[code] || false;
  return {
    status,
    code,
    message,
    error: message,
    retryable,
    retryAfter: retryable ? (status === 429 ? 60 : 5) : null,
    details_url: `docs/errors#${code}`,
    ...extra,
  };
}

const RATE_LIMIT_HEADERS = {
  "RateLimit-Policy": { description: "Limit policy, e.g. `100;w=60`", schema: { type: "string" } },
  "RateLimit-Limit": { description: "Requests allowed in the current window", schema: { type: "integer" } },
  "RateLimit-Remaining": { description: "Requests left in the current window", schema: { type: "integer" } },
  "RateLimit-Reset": { description: "Seconds until the window resets", schema: { type: "integer" } },
};

// ── Error-code catalogue ────────────────────────────────────────────────────

function listJsFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...listJsFiles(full));
    else if (name.endsWith(".js")) out.push(full);
  }
  return out;
}

/** Scan src/ for sendError(res, <status>, "<code>", "<message>") calls. */
export function collectErrorCodes(srcDir = SRC_DIR) {
  const codes = new Map();
  const re = /sendError\(\s*\w+\s*,\s*(\d{3})\s*,\s*["']([a-z0-9_]+)["']\s*(?:,\s*(["'`])((?:(?!\3).)*)\3)?/g;
  for (const file of listJsFiles(srcDir)) {
    const source = readFileSync(file, "utf8");
    let m;
    while ((m = re.exec(source))) {
      const [, status, code, , message] = m;
      const entry = codes.get(code) ?? { code, statuses: new Set(), example: null };
      entry.statuses.add(Number(status));
      if (!entry.example && message && !message.includes("${")) entry.example = message;
      codes.set(code, entry);
    }
  }
  for (const [status, code] of Object.entries(defaultErrorCodes)) {
    const entry = codes.get(code) ?? { code, statuses: new Set(), example: null };
    entry.statuses.add(Number(status));
    codes.set(code, entry);
  }
  for (const code of Object.keys(STABLE_ERROR_CODES)) {
    if (!codes.has(code)) codes.set(code, { code, statuses: new Set(code === "request_timeout" ? [503] : []), example: null });
  }
  return [...codes.values()]
    .map((e) => ({
      code: e.code,
      statuses: [...e.statuses].sort(),
      stable: e.code in STABLE_ERROR_CODES,
      retryable: retryableErrorCodes[e.code] || false,
      meaning: STABLE_ERROR_CODES[e.code] ?? e.example ?? e.code.replace(/_/g, " "),
    }))
    .sort((a, b) => Number(b.stable) - Number(a.stable) || a.code.localeCompare(b.code));
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function serverOf(pathItem) {
  return pathItem?.servers?.[0]?.url ?? DEFAULT_SERVER;
}

export function absolutePath(specPath, pathItem) {
  const server = serverOf(pathItem).replace(/\/$/, "");
  return `${server}${specPath}`.replace(/\/+/g, "/") || "/";
}

function titleCase(s) {
  return s.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()).trim();
}

function tagFromSource(source) {
  const rel = source.replace(/^src\/routes\//, "").replace(/\.js$/, "").replace(/\/index$/, "");
  if (rel === source || rel === "src/index") return "Platform";
  return titleCase(rel.split("/").join(" "));
}

function operationIdFor(method, absPath) {
  const words = absPath
    .replace(/^\/api\/v1/, "")
    .split("/")
    .filter(Boolean)
    .map((seg) => seg.replace(/[{}]/g, "").replace(/[^A-Za-z0-9]+/g, " ").trim())
    .flatMap((seg) => (seg.startsWith(":") ? [] : seg.split(" ")))
    .filter(Boolean);
  const pascal = words.map((w) => w[0].toUpperCase() + w.slice(1)).join("");
  return `${method}${pascal || "Root"}`;
}

function pathParams(path) {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
}

function paramSchema(name) {
  if (/contractId$/i.test(name)) return { $ref: "#/components/schemas/ContractId" };
  if (/(wallet|address)$/i.test(name)) return { type: "string", example: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN" };
  if (/(^id$|Id$)/.test(name)) return { type: "string", example: "1" };
  return { type: "string" };
}

function isAdminPath(abs) {
  return abs.startsWith("/admin") || /\/admin(\/|$)/.test(abs);
}

function rateLimitTiersFor(method, abs, limiterMounts, limits) {
  const tiers = [];
  if (!limits.general.exempt.includes(abs)) tiers.push("general");
  for (const [limiter, mounts] of Object.entries(limiterMounts)) {
    const tier = LIMITER_TIERS[limiter];
    const applies = mounts.some(
      (m) => (abs === m.prefix || abs.startsWith(`${m.prefix}/`)) && (!m.method || m.method === method)
    );
    if (applies && !tiers.includes(tier)) tiers.push(tier);
  }
  return tiers;
}

function describeTier(name, t) {
  const seconds = Math.round(t.windowMs / 1000);
  if (name === "general") {
    return `general: ${t.anonymousMax} req/${seconds}s per IP without a key, ${t.authenticatedMax} req/${seconds}s per x-api-key`;
  }
  return `${name}: ${t.max} req/${seconds}s per ${t.key}`;
}

function curlSample(method, abs, op, spec) {
  const url = `http://localhost:3001${abs.replace(/\{([^}]+)\}/g, (_, p) => {
    const ex = exampleFromSchema(spec, paramSchema(p));
    return encodeURIComponent(String(ex ?? p));
  })}`;
  const lines = [`curl -X ${method.toUpperCase()} "${url}"`];
  const security = op.security ?? spec.security ?? [];
  if (security.some((s) => "BearerAuth" in s)) lines.push(`  -H "Authorization: Bearer $ADMIN_TOKEN"`);
  else if (security.some((s) => "ApiKeyAuth" in s || "SandboxApiKey" in s)) lines.push(`  -H "x-api-key: $API_KEY"`);
  const body = op.requestBody?.content?.["application/json"];
  if (body) {
    lines.push(`  -H "Content-Type: application/json"`);
    lines.push(`  -d '${JSON.stringify(body.example ?? exampleFromSchema(spec, body.schema) ?? {})}'`);
  }
  return lines.join(" \\\n");
}

// ── Builder ─────────────────────────────────────────────────────────────────

let cached = null;

export function buildOpenApiSpec({ env = process.env, routes, limiterMounts } = {}) {
  const spec = clone(openApiSpec);
  const limits = getRateLimitConfig(env);
  const mounted = routes ?? collectMountedRoutes();
  const limiterMap = limiterMounts ?? collectLimiterMounts(Object.keys(LIMITER_TIERS));
  const errorCodes = collectErrorCodes();

  // ── Document-level sections ───────────────────────────────────────────────
  const s = (ms) => Math.round(ms / 1000);
  spec.info.description = [
    "HTTP API for managing royalty distribution smart contracts on the Stellar/Soroban network.",
    "",
    "## Authentication",
    "- **API key** (`x-api-key: <key>`): RBAC key issued via `/admin/api-keys`. Optional on most read endpoints; it raises the general rate limit and grants the role bound to the key. The partner API (`/api/v1/partner/*`) requires it and also accepts `Authorization: Bearer <key>`.",
    "- **Admin bearer token** (`Authorization: Bearer <ADMIN_ROTATE_TOKEN>`): legacy guard for `/admin/rotate-key`, `/admin/key-status` and `/admin/users`; an admin-role API key is also accepted.",
    "- **Signed requests**: `POST /initialize`, `/distribute`, `/batch-distribute` and `/secondary-royalty/*` additionally require a request signature (see `verify-signature.js`).",
    "",
    "## Rate limits",
    "Limits are per window and enforced by `express-rate-limit`; responses carry `RateLimit-Policy`, `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` headers. Exceeding a limit returns **429** with code `too_many_requests` and a `Retry-After` header (seconds). Each operation lists the tiers that apply in `x-rate-limit`.",
    "",
    "| Tier | Limit (defaults) | Keyed by | Configure with |",
    "|---|---|---|---|",
    `| general (all routes except health probes) | ${limits.general.anonymousMax} req/${s(limits.general.windowMs)}s anonymous, ${limits.general.authenticatedMax} req/${s(limits.general.windowMs)}s with x-api-key | ${limits.general.key} | ${limits.general.env.join(", ")} |`,
    `| write | ${limits.write.max} req/${s(limits.write.windowMs)}s | ${limits.write.key} | ${limits.write.env.join(", ")} |`,
    `| read (analytics, history, archive, audit) | ${limits.read.max} req/${s(limits.read.windowMs)}s | ${limits.read.key} | ${limits.read.env.join(", ")} |`,
    `| simulate | ${limits.simulate.max} req/${s(limits.simulate.windowMs)}s | ${limits.simulate.key} | ${limits.simulate.env.join(", ")} |`,
    `| admin (/admin/*) | ${limits.admin.max} req/${s(limits.admin.windowMs)}s | ${limits.admin.key} | ${limits.admin.env.join(", ")} |`,
    "",
    "## Errors",
    "Every error uses the `Error` schema (`status`, `code`, `message`, `error`, `retryable`, `retryAfter`, `details_url`). Branch on `code`, never on `message`. The full catalogue of codes the server can emit is in `x-error-codes`; codes marked `stable: true` are guaranteed not to change.",
    "",
    "## Versioning",
    "`/api/v1/*` is canonical. Legacy `/api/*` paths redirect (HTTP 308) with `Deprecation`, `Sunset` and `Link` headers.",
    "",
    "Operations marked `x-generated: true` were discovered from the router source and have path/method/parameters/errors documented, but no hand-written request/response schema yet.",
  ].join("\n");

  spec["x-rate-limits"] = {
    general: { windowSeconds: s(limits.general.windowMs), anonymousMax: limits.general.anonymousMax, authenticatedMax: limits.general.authenticatedMax, keyedBy: limits.general.key, env: limits.general.env, exempt: limits.general.exempt },
    write: { windowSeconds: s(limits.write.windowMs), max: limits.write.max, keyedBy: limits.write.key, env: limits.write.env },
    read: { windowSeconds: s(limits.read.windowMs), max: limits.read.max, keyedBy: limits.read.key, env: limits.read.env },
    simulate: { windowSeconds: s(limits.simulate.windowMs), max: limits.simulate.max, keyedBy: limits.simulate.key, env: limits.simulate.env },
    admin: { windowSeconds: s(limits.admin.windowMs), max: limits.admin.max, keyedBy: limits.admin.key, env: limits.admin.env },
    headers: [...Object.keys(RATE_LIMIT_HEADERS), "Retry-After"],
    exceededStatus: 429,
    exceededCode: "too_many_requests",
  };
  spec["x-error-codes"] = errorCodes;

  // ── Components ────────────────────────────────────────────────────────────
  const components = spec.components;
  components.securitySchemes.SandboxApiKey.description =
    "API key for the interactive explorer. When the server sets API_DOCS_SANDBOX_KEY, Swagger UI at /api/docs is pre-authorised with it; otherwise paste a key issued for a non-production environment into the Authorize dialog.";
  components.securitySchemes.ApiKeyAuth.description =
    "RBAC API key in the `x-api-key` header. Raises the general rate limit and grants the role bound to the key.";
  components.schemas.ValidationIssue = {
    type: "object",
    required: ["message"],
    properties: { field: { type: "string", example: "contributorAddress" }, message: { type: "string", example: "Invalid Stellar address" } },
  };
  components.schemas.Error = {
    type: "object",
    description: "Standard error body built by src/error-response.js.",
    required: ["status", "code", "message", "error", "retryable"],
    properties: {
      status: { type: "integer", example: 404, description: "HTTP status, duplicated in the body" },
      code: { type: "string", example: "not_found", description: "Stable machine-readable code; see x-error-codes" },
      message: { type: "string", example: "Contract not found", description: "Human-readable, safe to display" },
      error: { type: "string", example: "Contract not found", description: "Same as message (backward compatibility)" },
      retryable: { type: "boolean", example: false },
      retryAfter: { type: "integer", nullable: true, example: null, description: "Suggested retry delay in seconds" },
      details_url: { type: "string", example: "docs/errors#not_found" },
      details: { type: "array", items: { $ref: "#/components/schemas/ValidationIssue" }, description: "Validation errors only" },
    },
  };
  components.schemas.RateLimitError = {
    allOf: [{ $ref: "#/components/schemas/Error" }],
    example: errorExample(429, "too_many_requests", "Too many requests, please try again later."),
  };
  components.headers = { ...(components.headers ?? {}), ...RATE_LIMIT_HEADERS, "Retry-After": { description: "Seconds to wait before retrying", schema: { type: "integer" } } };
  components.responses = components.responses ?? {};
  for (const [name, [status, code, message, extra]] of Object.entries(STANDARD_RESPONSES)) {
    const response = {
      description: STABLE_ERROR_CODES[code] ?? code,
      content: { "application/json": { schema: { $ref: "#/components/schemas/Error" }, example: errorExample(status, code, message, extra) } },
    };
    if (status === 429) response.headers = { "Retry-After": { $ref: "#/components/headers/Retry-After" }, ...Object.fromEntries(Object.keys(RATE_LIMIT_HEADERS).map((h) => [h, { $ref: `#/components/headers/${h}` }])) };
    components.responses[name] = response;
  }

  // ── Add undocumented mounted routes ───────────────────────────────────────
  const documented = new Map();
  for (const [p, item] of Object.entries(spec.paths)) {
    for (const m of HTTP_METHODS) if (item[m]) documented.set(`${m} ${absolutePath(p, item)}`, { p, m });
  }
  // Hand-written operations that no mounted route serves are flagged rather
  // than silently published as if they worked. `openapi:validate` fails on
  // any such operation that is not explicitly acknowledged.
  const mountedKeys = new Set(mounted.map((r) => `${r.method} ${r.path}`));
  const notMounted = [];
  for (const [key, { p, m }] of documented) {
    if (mountedKeys.has(key)) continue;
    const op = spec.paths[p][m];
    op["x-route-status"] = "not-mounted";
    op.deprecated = true;
    op.description = `${op.description ? `${op.description}\n\n` : ""}**Not currently served:** no route in src/index.js handles ${m.toUpperCase()} ${key.slice(m.length + 1)}. Requests return 404.`;
    notMounted.push(`${m.toUpperCase()} ${key.slice(m.length + 1)}`);
  }
  spec["x-not-mounted"] = notMounted;
  const coverage = { handWritten: 0, generated: 0, aliases: 0 };
  for (const route of mounted) {
    const key = `${route.method} ${route.path}`;
    if (documented.has(key)) {
      coverage.handWritten++;
      continue;
    }
    const inV1 = route.path === DEFAULT_SERVER || route.path.startsWith(`${DEFAULT_SERVER}/`);
    const specPath = inV1 ? route.path.slice(DEFAULT_SERVER.length) || "/" : route.path;
    const existing = spec.paths[specPath];
    if (existing && !inV1 && serverOf(existing) !== "/") {
      // Same relative path already documented under another server (e.g. bare
      // /metrics vs /api/v1/metrics). Record it as an alias of that operation.
      const op = existing[route.method];
      if (op) {
        op["x-aliases"] = [...new Set([...(op["x-aliases"] ?? []), route.path])];
        documented.set(key, { p: specPath, m: route.method });
        coverage.aliases++;
        continue;
      }
    }
    const item = (spec.paths[specPath] = existing ?? (inV1 ? {} : { servers: [{ url: "/", description: "Unversioned route" }] }));
    const tag = tagFromSource(route.source);
    const op = {
      tags: [tag],
      summary: `${route.method.toUpperCase()} ${route.path}`,
      description: `Discovered from \`${route.source}\`. Request and response bodies are not hand-documented yet; see the route source for field-level details.`,
      "x-generated": true,
      responses: {
        [route.method === "post" ? "201" : "200"]: {
          description: route.method === "post" ? "Created / accepted" : "Success",
          content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
        },
      },
    };
    if (["post", "put", "patch"].includes(route.method)) {
      op.requestBody = { required: false, content: { "application/json": { schema: { type: "object", additionalProperties: true }, example: {} } } };
    }
    item[route.method] = op;
    documented.set(key, { p: specPath, m: route.method });
    coverage.generated++;
  }
  spec["x-route-coverage"] = { mountedOperations: mounted.length, ...coverage };

  // Ensure tags used by generated operations exist.
  const knownTags = new Set(spec.tags.map((t) => t.name));

  // ── Normalise every operation ─────────────────────────────────────────────
  const usedIds = new Set();
  for (const [p, item] of Object.entries(spec.paths)) {
    const abs = absolutePath(p, item);
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!op) continue;

      let id = op.operationId ?? operationIdFor(method, abs);
      for (let n = 2; usedIds.has(id); n++) id = `${op.operationId ?? operationIdFor(method, abs)}${n}`;
      op.operationId = id;
      usedIds.add(id);

      for (const tag of op.tags ?? []) {
        if (!knownTags.has(tag)) {
          spec.tags.push({ name: tag, description: `${tag} endpoints` });
          knownTags.add(tag);
        }
      }

      // Declare every templated path parameter.
      const declared = new Set([...(item.parameters ?? []), ...(op.parameters ?? [])].filter((x) => x.in === "path").map((x) => x.name));
      for (const name of pathParams(p)) {
        if (!declared.has(name)) {
          op.parameters = [...(op.parameters ?? []), { name, in: "path", required: true, schema: paramSchema(name) }];
        }
      }

      if (isAdminPath(abs) && !op.security) op.security = [{ ApiKeyAuth: [] }, { BearerAuth: [] }];

      // Standard error responses.
      const r = (op.responses = op.responses ?? {});
      const ref = (name) => ({ $ref: `#/components/responses/${name}` });
      const hasInput = Boolean(op.requestBody) || pathParams(p).length > 0 || (op.parameters ?? []).some((x) => x.in === "query");
      if (hasInput && !r["400"]) r["400"] = ref("BadRequest");
      if (method === "post" && op.requestBody && !r["415"]) r["415"] = ref("UnsupportedMediaType");
      if (op.requestBody && !r["413"]) r["413"] = ref("PayloadTooLarge");
      if (isAdminPath(abs) || (op.security ?? []).some((sec) => "BearerAuth" in sec)) {
        if (!r["401"]) r["401"] = ref("Unauthorized");
        if (!r["403"]) r["403"] = ref("Forbidden");
      }
      const tiers = rateLimitTiersFor(method, abs, limiterMap, limits);
      if (tiers.length && !r["429"]) r["429"] = ref("TooManyRequests");
      if (!r["500"]) r["500"] = ref("InternalServerError");
      if (!r["503"]) r["503"] = ref("ServiceUnavailable");

      // Bare `{ description }` error responses get the standard body + example.
      for (const [status, resp] of Object.entries(r)) {
        if (resp.$ref || Number(status) < 400 || resp.content) continue;
        const std = STANDARD_RESPONSES[STATUS_TO_RESPONSE[Number(status)]];
        const code = std ? std[1] : defaultErrorCodes[Number(status)] ?? "error";
        resp.content = {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
            example: errorExample(Number(status), code, resp.description ?? code),
          },
        };
      }

      // Examples for every JSON body that has a schema but no example.
      const json = op.requestBody?.content?.["application/json"];
      if (json?.schema && json.example === undefined && !json.examples) json.example = exampleFromSchema(spec, json.schema);
      for (const resp of Object.values(r)) {
        const body = resp.content?.["application/json"];
        if (body?.schema && body.example === undefined && !body.examples) body.example = exampleFromSchema(spec, body.schema);
      }

      op["x-rate-limit"] = tiers.map((t) => describeTier(t, limits[t]));
      op["x-codeSamples"] = [{ lang: "curl", label: "curl", source: curlSample(method, abs, op, spec) }];
    }
  }
  return spec;
}

/** Memoised spec for serving over HTTP. */
export function getOpenApiSpec() {
  if (!cached) cached = buildOpenApiSpec();
  return cached;
}
