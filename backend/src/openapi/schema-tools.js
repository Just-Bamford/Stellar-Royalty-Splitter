/**
 * Small, dependency-free helpers for the OpenAPI 3.0 subset used by this API
 * (#1604): $ref resolution, example generation, response validation and a YAML
 * emitter. Kept in-tree so `npm run generate-docs` / `openapi:validate` need no
 * extra packages.
 */

/** Resolve a local JSON pointer ("#/components/schemas/Error"). */
export function resolveRef(spec, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) throw new Error(`Unsupported $ref: ${ref}`);
  let node = spec;
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (node == null || !(key in node)) throw new Error(`Unresolvable $ref: ${ref}`);
    node = node[key];
  }
  return node;
}

function deref(spec, schema) {
  let s = schema;
  const seen = new Set();
  while (s && s.$ref) {
    if (seen.has(s.$ref)) throw new Error(`Circular $ref: ${s.$ref}`);
    seen.add(s.$ref);
    s = resolveRef(spec, s.$ref);
  }
  return s;
}

/** Build a representative example value from a schema. */
export function exampleFromSchema(spec, schema, depth = 0) {
  const s = deref(spec, schema);
  if (!s || depth > 8) return null;
  if (s.example !== undefined) return s.example;
  if (s.default !== undefined) return s.default;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  const variants = s.oneOf || s.anyOf;
  if (variants?.length) return exampleFromSchema(spec, variants[0], depth + 1);
  if (s.allOf?.length) {
    return Object.assign({}, ...s.allOf.map((part) => exampleFromSchema(spec, part, depth + 1) ?? {}));
  }
  const type = s.type ?? (s.properties ? "object" : s.items ? "array" : undefined);
  switch (type) {
    case "object": {
      const out = {};
      for (const [k, v] of Object.entries(s.properties ?? {})) out[k] = exampleFromSchema(spec, v, depth + 1);
      return out;
    }
    case "array":
      return s.items ? [exampleFromSchema(spec, s.items, depth + 1)] : [];
    case "integer":
      return s.minimum ?? 0;
    case "number":
      return s.minimum ?? 0;
    case "boolean":
      return true;
    case "string":
      if (s.format === "date-time") return "2026-01-01T00:00:00.000Z";
      if (s.format === "date") return "2026-01-01";
      if (s.format === "uri") return "https://example.com";
      if (s.format === "email") return "contributor@example.com";
      return "string";
    default:
      return s.nullable ? null : {};
  }
}

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (Number.isInteger(value)) return "integer";
  return typeof value;
}

/**
 * Validate a value against a schema. Supports type, nullable, enum, required,
 * properties, items, oneOf/anyOf/allOf and $ref. Unknown properties are allowed
 * (OpenAPI 3.0 default). Returns a list of error strings (empty = valid).
 */
export function validateAgainstSchema(spec, schema, value, path = "$") {
  const s = deref(spec, schema);
  if (!s) return [];
  if (value === null) return s.nullable || !s.type ? [] : [`${path}: null is not allowed`];
  const errors = [];
  if (s.allOf) for (const part of s.allOf) errors.push(...validateAgainstSchema(spec, part, value, path));
  for (const key of ["oneOf", "anyOf"]) {
    if (s[key]) {
      const ok = s[key].some((v) => validateAgainstSchema(spec, v, value, path).length === 0);
      if (!ok) errors.push(`${path}: does not match any ${key} variant`);
    }
  }
  if (s.type) {
    const actual = typeOf(value);
    const ok = s.type === actual || (s.type === "number" && actual === "integer");
    if (!ok) return [...errors, `${path}: expected ${s.type}, got ${actual}`];
  }
  if (Array.isArray(s.enum) && !s.enum.includes(value)) errors.push(`${path}: ${JSON.stringify(value)} not in enum`);
  if (typeOf(value) === "object") {
    for (const req of s.required ?? []) if (!(req in value)) errors.push(`${path}.${req}: required property missing`);
    for (const [k, sub] of Object.entries(s.properties ?? {})) {
      if (k in value) errors.push(...validateAgainstSchema(spec, sub, value[k], `${path}.${k}`));
    }
  }
  if (Array.isArray(value) && s.items) {
    value.forEach((item, i) => errors.push(...validateAgainstSchema(spec, s.items, item, `${path}[${i}]`)));
  }
  return errors;
}

/** Find the schema documented for a (path, method, status) response. */
export function responseSchema(spec, path, method, status, mediaType = "application/json") {
  const op = spec.paths?.[path]?.[method.toLowerCase()];
  if (!op) throw new Error(`No operation ${method.toUpperCase()} ${path} in spec`);
  let response = op.responses?.[String(status)] ?? op.responses?.[status];
  if (!response) throw new Error(`${method.toUpperCase()} ${path} does not document status ${status}`);
  if (response.$ref) response = resolveRef(spec, response.$ref);
  return response.content?.[mediaType]?.schema ?? null;
}

// ── YAML emitter ────────────────────────────────────────────────────────────
// Emits block-style YAML. Strings are always double-quoted with JSON escaping,
// which is valid YAML, so no value can be misread (e.g. "yes", "1.0", "null").

function yamlKey(key) {
  return /^[A-Za-z_$][\w$.\-/]*$/.test(key) && !/^(true|false|null|yes|no|on|off|y|n|~)$/i.test(key)
    ? key
    : JSON.stringify(String(key));
}

function yamlScalar(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function isEmpty(v) {
  return (Array.isArray(v) && v.length === 0) || (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0);
}

export function toYaml(value, indent = 0) {
  const pad = "  ".repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return value
      .map((item) => {
        if (item && typeof item === "object" && !isEmpty(item)) {
          const body = toYaml(item, indent + 1).replace(/^\s+/, "");
          return `${pad}- ${body}`;
        }
        return `${pad}- ${isEmpty(item) ? (Array.isArray(item) ? "[]" : "{}") : yamlScalar(item)}`;
      })
      .join("\n");
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return "{}";
    return entries
      .map(([k, v]) => {
        if (v && typeof v === "object" && !isEmpty(v)) return `${pad}${yamlKey(k)}:\n${toYaml(v, indent + 1)}`;
        if (isEmpty(v)) return `${pad}${yamlKey(k)}: ${Array.isArray(v) ? "[]" : "{}"}`;
        return `${pad}${yamlKey(k)}: ${yamlScalar(v)}`;
      })
      .join("\n");
  }
  return `${pad}${yamlScalar(value)}`;
}
