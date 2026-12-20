/**
 * Tests for the dependency security gates (#1607).
 * Run with: node --test .github/scripts/__tests__/dependency-gates.test.mjs
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  advisoryId,
  collectBlockingAdvisories,
  evaluateAudit,
  validateAllowlist,
  MAX_ACCEPTANCE_DAYS,
} from "../npm-audit-gate.mjs";
import { checkLicenses, isLicenseExpressionAllowed, isDeniedLicenseId } from "../license-check.mjs";

const TODAY = new Date("2026-12-20T00:00:00Z");

function advisory(name, severity, ghsa, extra = {}) {
  return {
    source: 1,
    name,
    dependency: name,
    title: `${name} issue`,
    url: `https://github.com/advisories/${ghsa}`,
    severity,
    range: "<1.0.0",
    ...extra,
  };
}

const report = {
  vulnerabilities: {
    ws: { name: "ws", severity: "high", via: [advisory("ws", "high", "GHSA-aaaa-bbbb-cccc")], fixAvailable: true },
    zod: {
      name: "zod",
      severity: "high",
      via: [advisory("zod", "high", "GHSA-dddd-eeee-ffff"), advisory("zod", "moderate", "GHSA-1111-2222-3333")],
      fixAvailable: { name: "zod", version: "4.0.0", isSemVerMajor: true },
    },
    // Transitive pointer entries must not be double counted.
    "@apollo/server": { name: "@apollo/server", severity: "high", via: ["zod"], fixAvailable: true },
    lodash: { name: "lodash", severity: "moderate", via: [advisory("lodash", "moderate", "GHSA-4444-5555-6666")] },
  },
  metadata: { vulnerabilities: { high: 2, critical: 0, moderate: 1, low: 0 } },
};

describe("npm-audit-gate", () => {
  test("advisoryId extracts the GHSA id from the advisory URL", () => {
    assert.equal(advisoryId({ url: "https://github.com/advisories/GHSA-q7rr-3cgh-j5r3" }), "GHSA-q7rr-3cgh-j5r3");
    assert.equal(advisoryId({ source: 42 }), "npm-42");
  });

  test("collects only high/critical advisories, once each", () => {
    const found = collectBlockingAdvisories(report);
    assert.deepEqual(
      found.map((a) => `${a.id}:${a.package}`),
      ["GHSA-aaaa-bbbb-cccc:ws", "GHSA-dddd-eeee-ffff:zod"]
    );
  });

  test("fails when a high advisory is not allowlisted", () => {
    const result = evaluateAudit(report, { advisories: [] }, TODAY);
    assert.equal(result.ok, false);
    assert.equal(result.blocking.length, 2);
  });

  test("passes when every blocking advisory is accepted with a reason and expiry", () => {
    const allowlist = {
      advisories: [
        { id: "GHSA-aaaa-bbbb-cccc", package: "ws", reason: "unreachable", expires: "2027-01-31" },
        { id: "GHSA-dddd-eeee-ffff", package: "zod", reason: "major upgrade planned", expires: "2027-02-15" },
      ],
    };
    const result = evaluateAudit(report, allowlist, TODAY);
    assert.equal(result.ok, true);
    assert.equal(result.accepted.length, 2);
    assert.equal(result.stale.length, 0);
  });

  test("an allowlist entry for a different package does not suppress the advisory", () => {
    const allowlist = {
      advisories: [
        { id: "GHSA-aaaa-bbbb-cccc", package: "not-ws", reason: "x", expires: "2027-01-31" },
        { id: "GHSA-dddd-eeee-ffff", package: "zod", reason: "x", expires: "2027-01-31" },
      ],
    };
    const result = evaluateAudit(report, allowlist, TODAY);
    assert.equal(result.ok, false);
    assert.deepEqual(result.blocking.map((b) => b.package), ["ws"]);
    assert.deepEqual(result.stale.map((s) => s.package), ["not-ws"]);
  });

  test("an expired acceptance fails the gate", () => {
    const allowlist = {
      advisories: [
        { id: "GHSA-aaaa-bbbb-cccc", package: "ws", reason: "x", expires: "2026-12-01" },
        { id: "GHSA-dddd-eeee-ffff", package: "zod", reason: "x", expires: "2027-01-31" },
      ],
    };
    const result = evaluateAudit(report, allowlist, TODAY);
    assert.equal(result.ok, false);
    assert.match(result.problems.join("\n"), /expired on 2026-12-01/);
  });

  test("rejects entries without a reason or with an over-long acceptance window", () => {
    const tooFar = new Date(TODAY.getTime() + (MAX_ACCEPTANCE_DAYS + 5) * 86400000).toISOString().slice(0, 10);
    const problems = validateAllowlist(
      {
        advisories: [
          { id: "GHSA-aaaa-bbbb-cccc", package: "ws", expires: "2027-01-31" },
          { id: "GHSA-dddd-eeee-ffff", package: "zod", reason: "x", expires: tooFar },
          { id: "GHSA-dddd-eeee-ffff", package: "zod", reason: "x", expires: "soon" },
        ],
      },
      TODAY
    );
    assert.equal(problems.length, 3);
    assert.match(problems[0], /missing `reason`/);
    assert.match(problems[1], /more than \d+ days/);
    assert.match(problems[2], /YYYY-MM-DD/);
  });

  test("the committed workspace allowlists are structurally valid today", async () => {
    const { readFileSync } = await import("node:fs");
    for (const ws of ["backend", "frontend"]) {
      const url = new URL(`../../../${ws}/.npm-audit-allowlist.json`, import.meta.url);
      const problems = validateAllowlist(JSON.parse(readFileSync(url, "utf8")), new Date());
      assert.deepEqual(problems, [], `${ws}/.npm-audit-allowlist.json`);
    }
  });
});

describe("license-check", () => {
  test("denies strong copyleft and proprietary identifiers, allows weak copyleft", () => {
    for (const id of ["GPL-3.0", "GPL-2.0-only", "GPL-3.0-or-later", "AGPL-3.0", "SSPL-1.0", "UNLICENSED", "BUSL-1.1"]) {
      assert.equal(isDeniedLicenseId(id), true, id);
    }
    for (const id of ["MIT", "LGPL-3.0", "LGPL-2.1-or-later", "MPL-2.0", "Apache-2.0", "ISC", "0BSD"]) {
      assert.equal(isDeniedLicenseId(id), false, id);
    }
  });

  test("honours SPDX OR / AND expressions", () => {
    assert.equal(isLicenseExpressionAllowed("(MIT OR GPL-3.0)"), true);
    assert.equal(isLicenseExpressionAllowed("(MIT AND GPL-3.0)"), false);
    assert.equal(isLicenseExpressionAllowed("GPL-2.0 WITH Classpath-exception-2.0"), false);
    assert.equal(isLicenseExpressionAllowed("(MPL-2.0 OR Apache-2.0)"), true);
  });

  test("reports violations, warns on missing licenses, and respects the allowlist", () => {
    const lockfile = {
      packages: {
        "": { name: "app" },
        "node_modules/ok": { version: "1.0.0", license: "MIT" },
        "node_modules/bad": { version: "2.0.0", license: "AGPL-3.0", dev: true },
        "node_modules/nolicense": { version: "0.1.0" },
        "node_modules/legacy": { version: "1.0.0", license: { type: "GPL-2.0" } },
        "node_modules/a/node_modules/dual": { version: "1.0.0", license: ["MIT", "GPL-2.0"] },
      },
    };
    const result = checkLicenses(lockfile, { packages: { legacy: "dual-licensed commercially, see LEGAL-42" } });
    assert.equal(result.ok, false);
    assert.deepEqual(result.violations.map((v) => v.name), ["bad"]);
    assert.deepEqual(result.unknown.map((u) => u.name), ["nolicense"]);
  });

  test("the committed lockfiles contain no incompatible licenses", async () => {
    const { readFileSync } = await import("node:fs");
    for (const ws of ["backend", "frontend"]) {
      const url = new URL(`../../../${ws}/package-lock.json`, import.meta.url);
      const { violations } = checkLicenses(JSON.parse(readFileSync(url, "utf8")));
      assert.deepEqual(violations, [], `${ws}/package-lock.json`);
    }
  });
});
