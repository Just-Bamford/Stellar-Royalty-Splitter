#!/usr/bin/env node
/**
 * Blocking npm audit gate (#1607).
 *
 * Fails when `npm audit` reports a HIGH or CRITICAL advisory that is not
 * recorded in the workspace's reviewed allowlist (`.npm-audit-allowlist.json`).
 * Mirrors the Rust policy in `.cargo/audit.toml`: an accepted advisory is an
 * explicit, dated security decision, never a way to quiet the build.
 *
 * Allowlist entries must carry:
 *   - id        GHSA id (e.g. "GHSA-q7rr-3cgh-j5r3")
 *   - package   the vulnerable package name
 *   - reason    why it cannot be fixed now (usually: only a major upgrade fixes it)
 *   - expires   ISO date (YYYY-MM-DD), at most MAX_ACCEPTANCE_DAYS in the future
 *
 * An expired entry fails the gate, so every accepted risk is re-reviewed at
 * least once per acceptance window. Entries that no longer match any advisory
 * are reported as stale so the list shrinks as upgrades land.
 *
 * Usage (from a workspace directory):
 *   node ../.github/scripts/npm-audit-gate.mjs [--allowlist .npm-audit-allowlist.json] [--input audit.json]
 *
 * Without --input the script runs `npm audit --json` itself.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const BLOCKING_SEVERITIES = new Set(["high", "critical"]);
export const MAX_ACCEPTANCE_DAYS = 120;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Extract the GHSA id from an advisory URL such as https://github.com/advisories/GHSA-xxxx. */
export function advisoryId(via) {
  const url = typeof via.url === "string" ? via.url : "";
  const match = url.match(/GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}/i);
  if (match) return match[0];
  return via.source != null ? `npm-${via.source}` : "unknown";
}

/**
 * Flatten an `npm audit --json` (v7+) report into one record per
 * (advisory, package) pair at a blocking severity.
 */
export function collectBlockingAdvisories(report) {
  const found = new Map();
  for (const [name, vuln] of Object.entries(report?.vulnerabilities ?? {})) {
    for (const via of vuln.via ?? []) {
      if (typeof via !== "object" || via === null) continue; // transitive pointer, reported on its own package
      if (!BLOCKING_SEVERITIES.has(via.severity)) continue;
      const id = advisoryId(via);
      const pkg = via.name ?? name;
      const key = `${id}::${pkg}`;
      if (!found.has(key)) {
        found.set(key, {
          id,
          package: pkg,
          severity: via.severity,
          title: via.title ?? "",
          range: via.range ?? "",
          url: via.url ?? "",
          fixAvailable: vuln.fixAvailable ?? false,
        });
      }
    }
  }
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id) || a.package.localeCompare(b.package));
}

/** Validate allowlist structure; returns a list of human-readable problems. */
export function validateAllowlist(allowlist, today = new Date()) {
  const problems = [];
  const entries = Array.isArray(allowlist?.advisories) ? allowlist.advisories : null;
  if (!entries) return ["allowlist must be an object with an `advisories` array"];
  const latest = new Date(today.getTime() + MAX_ACCEPTANCE_DAYS * DAY_MS);
  entries.forEach((entry, i) => {
    const where = `advisories[${i}]${entry?.id ? ` (${entry.id})` : ""}`;
    for (const field of ["id", "package", "reason", "expires"]) {
      if (typeof entry?.[field] !== "string" || entry[field].trim() === "") {
        problems.push(`${where}: missing \`${field}\``);
      }
    }
    if (typeof entry?.expires === "string") {
      const expires = new Date(`${entry.expires}T23:59:59Z`);
      if (Number.isNaN(expires.getTime())) {
        problems.push(`${where}: \`expires\` must be YYYY-MM-DD`);
      } else if (expires < today) {
        problems.push(`${where}: acceptance expired on ${entry.expires}; re-review or fix the advisory`);
      } else if (expires > latest) {
        problems.push(`${where}: \`expires\` is more than ${MAX_ACCEPTANCE_DAYS} days out; shorten the acceptance window`);
      }
    }
  });
  return problems;
}

/**
 * Compare blocking advisories against the allowlist.
 * Returns { blocking, accepted, stale, problems, ok }.
 */
export function evaluateAudit(report, allowlist = { advisories: [] }, today = new Date()) {
  const advisories = collectBlockingAdvisories(report);
  const problems = validateAllowlist(allowlist, today);
  const entries = Array.isArray(allowlist?.advisories) ? allowlist.advisories : [];
  const matches = (entry, adv) => entry.id === adv.id && (entry.package === adv.package || entry.package === "*");

  const blocking = [];
  const accepted = [];
  for (const adv of advisories) {
    const entry = entries.find((e) => matches(e, adv));
    if (entry) accepted.push({ ...adv, reason: entry.reason, expires: entry.expires });
    else blocking.push(adv);
  }
  const stale = entries.filter((e) => !advisories.some((adv) => matches(e, adv)));
  return { blocking, accepted, stale, problems, ok: blocking.length === 0 && problems.length === 0 };
}

function parseArgs(argv) {
  const args = { allowlist: ".npm-audit-allowlist.json", input: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--allowlist") args.allowlist = argv[++i];
    else if (argv[i] === "--input") args.input = argv[++i];
  }
  return args;
}

function runNpmAudit() {
  try {
    return execFileSync("npm", ["audit", "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    // npm audit exits non-zero whenever it finds anything; the JSON is still on stdout.
    if (err.stdout) return err.stdout;
    throw err;
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const raw = args.input ? readFileSync(args.input, "utf8") : runNpmAudit();
  const report = JSON.parse(raw);
  if (report.error) {
    console.error(`npm audit failed: ${report.error.summary ?? JSON.stringify(report.error)}`);
    process.exit(2);
  }
  const allowlistPath = resolve(args.allowlist);
  const allowlist = existsSync(allowlistPath)
    ? JSON.parse(readFileSync(allowlistPath, "utf8"))
    : { advisories: [] };

  const result = evaluateAudit(report, allowlist);
  const counts = report.metadata?.vulnerabilities ?? {};
  console.log(
    `npm audit: ${counts.critical ?? 0} critical, ${counts.high ?? 0} high, ${counts.moderate ?? 0} moderate, ${counts.low ?? 0} low`
  );
  for (const a of result.accepted) {
    console.log(`  accepted  ${a.severity.padEnd(8)} ${a.id} ${a.package} (until ${a.expires}): ${a.reason}`);
  }
  for (const s of result.stale) {
    console.log(`  stale     ${s.id} ${s.package}: no longer reported, remove it from the allowlist`);
  }
  for (const p of result.problems) console.log(`::error title=npm audit allowlist::${p}`);
  for (const b of result.blocking) {
    const fix = b.fixAvailable === true ? "fix available: npm audit fix" : b.fixAvailable ? `fix requires ${b.fixAvailable.name}@${b.fixAvailable.version}${b.fixAvailable.isSemVerMajor ? " (major)" : ""}` : "no fix published";
    console.log(`::error title=Vulnerable dependency::${b.severity} ${b.id} in ${b.package} ${b.range}: ${b.title} (${fix}) ${b.url}`);
  }
  if (!result.ok) {
    console.log("\nHigh/critical advisories must be fixed, or accepted in .npm-audit-allowlist.json with a reason and expiry. See SECURITY.md § Dependency remediation workflow.");
    process.exit(1);
  }
  console.log("npm audit gate passed: no unreviewed high or critical advisories.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
