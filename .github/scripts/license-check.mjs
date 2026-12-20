#!/usr/bin/env node
/**
 * Dependency license compliance check (#1607).
 *
 * Reads the workspace's package-lock.json (lockfile v2/v3 records each
 * package's declared license) and fails when a dependency is licensed ONLY
 * under a strong-copyleft or source-available license that is incompatible
 * with distributing this project under MIT:
 *   GPL, AGPL, SSPL, BUSL, Commons Clause, or "UNLICENSED" (proprietary).
 *
 * SPDX expressions are honoured: "(MIT OR GPL-3.0)" passes because MIT can be
 * chosen; "(MIT AND GPL-3.0)" fails. LGPL and MPL are weak copyleft and are
 * allowed. Packages that declare no license are reported as warnings so they
 * can be reviewed, but do not fail the check.
 *
 * Exceptions go in `.license-allowlist.json` as { "packages": { "<name>": "<reason>" } }.
 *
 * Usage (from a workspace directory):
 *   node ../.github/scripts/license-check.mjs [--lockfile package-lock.json] [--allowlist .license-allowlist.json]
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DENIED = [/^A?GPL-/i, /^GPL$/i, /^AGPL$/i, /^SSPL/i, /^BUSL/i, /^Commons-Clause$/i, /^UNLICENSED$/i];

export function isDeniedLicenseId(id) {
  const clean = id.trim().replace(/\+$/, "");
  if (/^LGPL/i.test(clean)) return false;
  return DENIED.some((re) => re.test(clean));
}

/**
 * Evaluate an SPDX expression. Returns true when the package is usable, i.e.
 * at least one OR-branch contains no denied license.
 */
export function isLicenseExpressionAllowed(expression) {
  const expr = String(expression).trim().replace(/^\(|\)$/g, "");
  // Parentheses beyond the outer pair are rare in npm metadata; treat them as grouping-free.
  const branches = expr.split(/\s+OR\s+/i);
  return branches.some((branch) =>
    branch
      .replace(/[()]/g, "")
      .split(/\s+AND\s+/i)
      .map((part) => part.trim().split(/\s+WITH\s+/i)[0])
      .every((id) => !isDeniedLicenseId(id))
  );
}

export function normalizeLicense(value) {
  if (value == null) return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(normalizeLicense).filter(Boolean).join(" OR ") || null;
  if (typeof value === "object" && value.type) return String(value.type);
  return null;
}

export function packageNameFromPath(path) {
  const idx = path.lastIndexOf("node_modules/");
  return idx === -1 ? path : path.slice(idx + "node_modules/".length);
}

export function checkLicenses(lockfile, allowlist = { packages: {} }) {
  const violations = [];
  const unknown = [];
  const allowed = allowlist?.packages ?? {};
  for (const [path, meta] of Object.entries(lockfile?.packages ?? {})) {
    if (!path || meta.link) continue; // root project / workspace links
    const name = meta.name ?? packageNameFromPath(path);
    const license = normalizeLicense(meta.license);
    if (allowed[name]) continue;
    if (!license) {
      unknown.push({ name, version: meta.version, path });
      continue;
    }
    if (!isLicenseExpressionAllowed(license)) {
      violations.push({ name, version: meta.version, license, dev: Boolean(meta.dev) });
    }
  }
  return { violations, unknown, ok: violations.length === 0 };
}

function main() {
  const argv = process.argv.slice(2);
  const opt = (flag, fallback) => {
    const i = argv.indexOf(flag);
    return i === -1 ? fallback : argv[i + 1];
  };
  const lockfile = JSON.parse(readFileSync(resolve(opt("--lockfile", "package-lock.json")), "utf8"));
  const allowlistPath = resolve(opt("--allowlist", ".license-allowlist.json"));
  const allowlist = existsSync(allowlistPath) ? JSON.parse(readFileSync(allowlistPath, "utf8")) : { packages: {} };

  const { violations, unknown, ok } = checkLicenses(lockfile, allowlist);
  for (const u of unknown) console.log(`::warning title=Undeclared license::${u.name}@${u.version} declares no license; review it manually`);
  for (const v of violations) {
    console.log(`::error title=Incompatible license::${v.name}@${v.version} is licensed ${v.license}${v.dev ? " (dev dependency)" : ""}`);
  }
  if (!ok) {
    console.log("\nReplace the dependency, or record a reviewed exception in .license-allowlist.json.");
    process.exit(1);
  }
  console.log(`License check passed (${unknown.length} package(s) without a declared license, see warnings).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
