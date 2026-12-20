#!/usr/bin/env node
/**
 * OpenAPI tooling (#1604).
 *
 *   node scripts/openapi.mjs generate   write backend/openapi.yaml from the built spec
 *   node scripts/openapi.mjs validate   structural validation + fail if openapi.yaml is stale
 *
 * Exposed as `npm run generate-docs` and `npm run openapi:validate` (run in CI).
 * The build uses default (unset) rate-limit env vars so the committed file is
 * deterministic regardless of the developer's local .env.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildOpenApiSpec } from "../src/openapi/build-spec.js";
import { validateOpenApiSpec } from "../src/openapi/validate-spec.js";
import { toYaml } from "../src/openapi/schema-tools.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const YAML_PATH = resolve(ROOT, "openapi.yaml");
const HEADER = "# GENERATED FILE: do not edit by hand. Source: src/swagger.js + src/openapi/build-spec.js.\n# Regenerate with `npm run generate-docs`; CI runs `npm run openapi:validate`.\n";

function render() {
  return `${HEADER}${toYaml(buildOpenApiSpec({ env: {} }))}\n`;
}

const command = process.argv[2];
if (command === "generate") {
  const spec = buildOpenApiSpec({ env: {} });
  const errors = validateOpenApiSpec(spec);
  writeFileSync(YAML_PATH, render());
  const ops = Object.values(spec.paths).reduce((n, item) => n + ["get", "post", "put", "patch", "delete"].filter((m) => item[m]).length, 0);
  console.log(`Wrote openapi.yaml: ${Object.keys(spec.paths).length} paths, ${ops} operations, ${spec["x-error-codes"].length} error codes.`);
  console.log(`Route coverage: ${JSON.stringify(spec["x-route-coverage"])}`);
  if (errors.length) {
    console.error(errors.map((e) => `  - ${e}`).join("\n"));
    process.exit(1);
  }
} else if (command === "validate") {
  const spec = buildOpenApiSpec({ env: {} });
  const errors = validateOpenApiSpec(spec);
  if (!existsSync(YAML_PATH) || readFileSync(YAML_PATH, "utf8") !== render()) {
    errors.push("openapi.yaml is out of date: run `npm run generate-docs` and commit the result");
  }
  if (errors.length) {
    console.error(`OpenAPI validation failed (${errors.length}):\n${errors.map((e) => `  - ${e}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`OpenAPI spec valid. Route coverage: ${JSON.stringify(spec["x-route-coverage"])}`);
} else {
  console.error("Usage: node scripts/openapi.mjs <generate|validate>");
  process.exit(2);
}
