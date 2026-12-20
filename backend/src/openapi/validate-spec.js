/**
 * Structural checks for the published OpenAPI document (#1604).
 * Used by `npm run openapi:validate` (CI) and tests/api-spec.test.js.
 */
import { resolveRef } from "./schema-tools.js";

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];

/**
 * Hand-documented operations known not to be served, each with the reason.
 * Anything else reported as not mounted fails validation, so a removed or
 * renamed route cannot leave stale documentation behind unnoticed.
 */
export const ACKNOWLEDGED_NOT_MOUNTED = {
  "GET /api/v1/analytics/{contractId}":
    "src/routes/analytics.js was replaced by the A/B-testing router (#973) and currently fails to import " +
    "(analytics-engine.js has no default export). The frontend still calls this path; restore the route, then remove this entry.",
};

function walkRefs(node, visit, path = "$") {
  if (Array.isArray(node)) node.forEach((v, i) => walkRefs(v, visit, `${path}[${i}]`));
  else if (node && typeof node === "object") {
    if (typeof node.$ref === "string") visit(node.$ref, path);
    for (const [k, v] of Object.entries(node)) if (k !== "$ref") walkRefs(v, visit, `${path}.${k}`);
  }
}

export function validateOpenApiSpec(spec) {
  const errors = [];
  if (spec.openapi !== "3.0.3") errors.push(`openapi must be 3.0.3 (got ${spec.openapi})`);
  if (!spec.info?.title || !spec.info?.version) errors.push("info.title and info.version are required");
  for (const scheme of ["ApiKeyAuth", "BearerAuth"]) {
    if (!spec.components?.securitySchemes?.[scheme]) errors.push(`securitySchemes.${scheme} is missing`);
  }
  if (!spec["x-rate-limits"]?.general) errors.push("x-rate-limits.general is missing");
  if (!Array.isArray(spec["x-error-codes"]) || spec["x-error-codes"].length === 0) errors.push("x-error-codes is empty");

  walkRefs(spec, (ref, where) => {
    try {
      resolveRef(spec, ref);
    } catch (e) {
      errors.push(`${where}: ${e.message}`);
    }
  });

  const ids = new Map();
  for (const [p, item] of Object.entries(spec.paths ?? {})) {
    if (!p.startsWith("/")) errors.push(`path "${p}" must start with /`);
    const templated = [...p.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!op) continue;
      const where = `${method.toUpperCase()} ${p}`;
      if (!op.operationId) errors.push(`${where}: missing operationId`);
      else if (ids.has(op.operationId)) errors.push(`${where}: duplicate operationId ${op.operationId} (also ${ids.get(op.operationId)})`);
      else ids.set(op.operationId, where);
      if (!op.summary) errors.push(`${where}: missing summary`);
      if (!op.tags?.length) errors.push(`${where}: missing tags`);

      const declared = [...(item.parameters ?? []), ...(op.parameters ?? [])]
        .map((x) => (x.$ref ? resolveRef(spec, x.$ref) : x))
        .filter((x) => x.in === "path")
        .map((x) => x.name);
      for (const name of templated) if (!declared.includes(name)) errors.push(`${where}: path parameter {${name}} not declared`);
      for (const name of declared) if (!templated.includes(name)) errors.push(`${where}: declares path parameter ${name} not in the path`);

      const statuses = Object.keys(op.responses ?? {});
      if (!statuses.some((s) => /^2\d\d$/.test(s))) errors.push(`${where}: no 2xx response documented`);
      if (!statuses.includes("500")) errors.push(`${where}: 500 response not documented`);
      if (op["x-rate-limit"]?.length && !statuses.includes("429")) errors.push(`${where}: rate limited but 429 not documented`);

      const bodies = [op.requestBody, ...Object.values(op.responses ?? {})]
        .filter(Boolean)
        .map((r) => (r.$ref ? resolveRef(spec, r.$ref) : r))
        .map((r) => r.content?.["application/json"])
        .filter(Boolean);
      for (const body of bodies) {
        if (body.schema && body.example === undefined && !body.examples) errors.push(`${where}: JSON body without an example`);
      }
      if (!op["x-codeSamples"]?.length) errors.push(`${where}: missing x-codeSamples request example`);
    }
  }

  const notMounted = spec["x-not-mounted"] ?? [];
  for (const op of notMounted) {
    if (!(op in ACKNOWLEDGED_NOT_MOUNTED)) errors.push(`${op} is documented but no mounted route serves it`);
  }
  for (const op of Object.keys(ACKNOWLEDGED_NOT_MOUNTED)) {
    if (!notMounted.includes(op)) errors.push(`${op} is now served: remove it from ACKNOWLEDGED_NOT_MOUNTED`);
  }
  return errors;
}
