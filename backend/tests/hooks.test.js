"use strict";

const path = require("path");
const { EventEmitter } = require("events");

// ---------------------------------------------------------------------------
// Test harness (minimal, dependency-free)
// ---------------------------------------------------------------------------

const results = { passed: 0, failed: 0, failures: [] };

function assert(condition, message) {
  if (!condition) {
    throw new Error(message || "Assertion failed");
  }
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(
      `${message || "Assertion failed"}: expected ${JSON.stringify(
        expected
      )}, got ${JSON.stringify(actual)}`
    );
  }
}

async function test(name, fn) {
  try {
    await fn();
    results.passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.failed += 1;
    results.failures.push({ name, err });
    console.error(`  ✗ ${name}`);
    console.error(`    ${err && err.stack ? err.stack : err}`);
  }
}

function flushPromises() {
  return new Promise((resolve) => setImmediate(resolve));
}

// ---------------------------------------------------------------------------
// Unhandled rejection tracking
// ---------------------------------------------------------------------------

const unhandledRejections = [];

function onUnhandledRejection(reason) {
  unhandledRejections.push(reason);
}

process.on("unhandledRejection", onUnhandledRejection);

// ---------------------------------------------------------------------------
// Module loading helpers
// ---------------------------------------------------------------------------

const backendRoot = path.resolve(__dirname, "..");

function tryRequire(relativePath) {
  try {
    // eslint-disable-next-line global-require, import/no-dynamic-require
    return require(path.join(backendRoot, relativePath));
  } catch (err) {
    return null;
  }
}

/**
 * Locate the hooks module. The repository has used a few different layouts
 * over time, so probe the common candidates.
 */
function loadHooksModule() {
  const candidates = [
    "src/hooks",
    "src/hooks/index",
    "src/hooks/index.js",
    "src/lib/hooks",
    "src/utils/hooks",
    "hooks",
    "hooks/index",
    "src/hooks.js",
    "src/hooks/index.js",
  ];

  for (const candidate of candidates) {
    const mod = tryRequire(candidate);
    if (mod) return mod;
  }
  return null;
}

/**
 * Locate the logger module.
 */
function loadLoggerModule() {
  const candidates = [
    "src/logger",
    "src/utils/logger",
    "src/lib/logger",
    "src/logging/logger",
    "logger",
    "src/logger.js",
  ];

  for (const candidate of candidates) {
    const mod = tryRequire(candidate);
    if (mod) return mod;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Fake logger
// ---------------------------------------------------------------------------

function createFakeLogger() {
  const calls = { error: [], warn: [], info: [], debug: [], log: [] };

  const record = (level) => (...args) => {
    calls[level].push(args);
  };

  const logger = {
    calls,
    error: record("error"),
    warn: record("warn"),
    info: record("info"),
    debug: record("debug"),
    log: record("log"),
    // Some loggers expose child()/withContext()
    child() {
      return logger;
    },
    withContext() {
      return logger;
    },
  };

  return logger;
}

function flattenCallArgs(args) {
  return args
    .map((a) => {
      if (a instanceof Error) return `${a.name}: ${a.message}`;
      if (typeof a === "string") return a;
      try {
        return JSON.stringify(a);
      } catch (_) {
        return String(a);
      }
    })
    .join(" ");
}

function loggerHasEntry(logger, levels, needles) {
  for (const level of levels) {
    const entries = logger.calls[level] || [];
    for (const args of entries) {
      const text = flattenCallArgs(args);
      if (needles.every((needle) => text.includes(needle))) {
        return true;
      }
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Hook invocation helpers
// ---------------------------------------------------------------------------

/**
 * Find a callable hook on the module (or its default export) that matches one
 * of the supplied names.
 */
function findHook(mod, names) {
  if (!mod) return null;
  const targets = [mod, mod.default, mod.hooks].filter(Boolean);

  for (const target of targets) {
    for (const name of names) {
      if (typeof target[name] === "function") {
        return { fn: target[name], name, target };
      }
    }
  }
  return null;
}

/**
 * Invoke a hook and return { returnedPromise, elapsedMs }.
 * The hook is expected to be fire-and-forget: it should return immediately
 * (i.e. not await the underlying async work).
 */
function invokeHook(fn, context) {
  const start = process.hrtime.bigint();
  const returned = fn(context);
  const end = process.hrtime.bigint();
  const elapsedMs = Number(end - start) / 1e6;
  return { returned, elapsedMs };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

async function run() {
  console.log("hooks.test.js — fire-and-forget hook error handling");

  const hooksMod = loadHooksModule();
  const loggerMod = loadLoggerModule();

  const hookNames = [
    "onEvent",
    "afterEvent",
    "postEvent",
    "onRequest",
    "afterRequest",
    "onResponse",
    "onError",
    "onAudit",
    "audit",
    "hook",
    "runHook",
    "fireHook",
    "emitHook",
  ];

  const hook = findHook(hooksMod, hookNames);

  // -------------------------------------------------------------------------
  // 1. Module presence
  // -------------------------------------------------------------------------
  await test("hooks module is loadable", () => {
    assert(hooksMod, "Could not load hooks module from expected locations");
  });

  await test("logger module is loadable", () => {
    assert(loggerMod, "Could not load logger module from expected locations");
  });

  // -------------------------------------------------------------------------
  // 2. Fire-and-forget invocation is not awaited
  // -------------------------------------------------------------------------
  await test("fire-and-forget hook returns immediately (not awaited)", async () => {
    assert(hook, "No hook function found to test");

    const fakeLogger = createFakeLogger();
    const originalLogger = loggerMod && loggerMod.logger;

    // Inject fake logger if the module exposes a mutable logger reference.
    if (loggerMod && "logger" in loggerMod) {
      try {
        loggerMod.logger = fakeLogger;
      } catch (_) {
        /* ignore read-only */
      }
    }

    let resolveSlow;
    const slowPromise = new Promise((resolve) => {
      resolveSlow = resolve;
    });

    const context = {
      logger: fakeLogger,
      event: "test.event",
      payload: { slow: true },
      // Provide a hook implementation that never resolves quickly.
      handler: () => slowPromise,
      hooks: { slow: () => slowPromise },
    };

    const { returned, elapsedMs } = invokeHook(hook.fn, context);

    // The hook must not block on the slow promise.
    assert(
      elapsedMs < 100,
      `Hook invocation took ${elapsedMs.toFixed(1)}ms — it appears to be awaited`
    );

    // If a promise is returned, it must not be the slow one.
    if (returned && typeof returned.then === "function") {
      let settled = false;
      returned.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        }
      );
      await flushPromises();
      assert(
        settled,
        "Hook returned a promise that did not settle immediately — it is awaiting the async work"
      );
    }

    resolveSlow();
    await flushPromises();

    if (loggerMod && originalLogger !== undefined) {
      try {
        loggerMod.logger = originalLogger;
      } catch (_) {
        /* ignore */
      }
    }
  });

  // -------------------------------------------------------------------------
  // 3. Rejecting hook is caught and logged
  // -------------------------------------------------------------------------
  await test("rejecting fire-and-forget hook logs error with hook name and message", async () => {
    assert(hook, "No hook function found to test");

    const fakeLogger = createFakeLogger();
    const originalLogger = loggerMod && loggerMod.logger;

    if (loggerMod && "logger" in loggerMod) {
      try {
        loggerMod.logger = fakeLogger;
      } catch (_) {
        /* ignore read-only */
      }
    }

    const failureMessage = "boom: hook exploded";
    const rejectingHandler = () => Promise.reject(new Error(failureMessage));

    const context = {
      logger: fakeLogger,
      event: "test.reject",
      payload: { fail: true },
      handler: rejectingHandler,
      hooks: { failing: rejectingHandler },
      name: "failing",
    };

    const { returned } = invokeHook(hook.fn, context);

    // Attach a no-op catch so the test itself never produces an unhandled
    // rejection if the hook returns a promise.
    if (returned && typeof returned.then === "function") {
      returned.catch(() => {});
    }

    // Allow the microtask queue / timers to drain so the .catch() runs.
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await flushPromises();

    const logged = loggerHasEntry(
      fakeLogger,
      ["error", "warn"],
      [failureMessage]
    );

    assert(
      logged,
      `Expected logger.error/warn to be called with "${failureMessage}". ` +
        `Captured calls: ${JSON.stringify(fakeLogger.calls)}`
    );

    // The log entry should reference the hook (name or event).
    const mentionsHook =
      loggerHasEntry(fakeLogger, ["error", "warn"], ["failing"]) ||
      loggerHasEntry(fakeLogger, ["error", "warn"], ["test.reject"]) ||
      loggerHasEntry(fakeLogger, ["error", "warn"], ["hook"]);

    assert(
      mentionsHook,
      "Expected error log to contain details about the hook that failed"
    );

    if (loggerMod && originalLogger !== undefined) {
      try {
        loggerMod.logger = originalLogger;
      } catch (_) {
        /* ignore */
      }
    }
  });

  // -------------------------------------------------------------------------
  // 4. No unhandled rejections emitted
  // -------------------------------------------------------------------------
  await test("no unhandledRejection events emitted during fire-and-forget hook failure", async () => {
    assert(hook, "No hook function found to test");

    const fakeLogger = createFakeLogger();
    const originalLogger = loggerMod && loggerMod.logger;

    if (loggerMod && "logger" in loggerMod) {
      try {
        loggerMod.logger = fakeLogger;
      } catch (_) {
        /* ignore read-only */
      }
    }

    const before = unhandledRejections.length;

    const rejectingHandler = () =>
      Promise.reject(new Error("unhandled-rejection-probe"));

    const context = {
      logger: fakeLogger,
      event: "test.unhandled",
      payload: {},
      handler: rejectingHandler,
      hooks: { probe: rejectingHandler },
      name: "probe",
    };

    const { returned } = invokeHook(hook.fn, context);
    if (returned && typeof returned.then === "function") {
      returned.catch(() => {});
    }

    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushPromises();

    assertEqual(
      unhandledRejections.length,
      before,
      "Expected no unhandledRejection events, but one was emitted"
    );

    if (loggerMod && originalLogger !== undefined) {
      try {
        loggerMod.logger = originalLogger;
      } catch (_) {
        /* ignore */
      }
    }
  });

  // -------------------------------------------------------------------------
  // 5. Errors are never swallowed
  // -------------------------------------------------------------------------
  await test("hook errors are logged (not swallowed)", async () => {
    assert(hook, "No hook function found to test");

    const fakeLogger = createFakeLogger();
    const originalLogger = loggerMod && loggerMod.logger;

    if (loggerMod && "logger" in loggerMod) {
      try {
        loggerMod.logger = fakeLogger;
      } catch (_) {
        /* ignore read-only */
      }
    }

    const rejectingHandler = () => Promise.reject(new Error("swallow-check"));

    const context = {
      logger: fakeLogger,
      event: "test.swallow",
      payload: {},
      handler: rejectingHandler,
      hooks: { swallow: rejectingHandler },
      name: "swallow",
    };

    const { returned } = invokeHook(hook.fn, context);
    if (returned && typeof returned.then === "function") {
      returned.catch(() => {});
    }

    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await flushPromises();

    const totalLogged =
      fakeLogger.calls.error.length +
      fakeLogger.calls.warn.length +
      fakeLogger.calls.info.length +
      fakeLogger.calls.debug.length +
      fakeLogger.calls.log.length;

    assert(
      totalLogged > 0,
      "Expected at least one log entry for the failing hook — error appears swallowed"
    );

    if (loggerMod && originalLogger !== undefined) {
      try {
        loggerMod.logger = originalLogger;
      } catch (_) {
        /* ignore */
      }
    }
  });

  // -------------------------------------------------------------------------
  // Summary
  // -------------------------------------------------------------------------
  console.log("");
  console.log(
    `hooks.test.js: ${results.passed} passed, ${results.failed} failed`
  );

  if (results.failed > 0) {
    process.exitCode = 1;
  }

  // Final guard: ensure no unhandled rejections leaked out of the suite.
  await new Promise((resolve) => setTimeout(resolve, 20));
  if (unhandledRejections.length > 0) {
    console.error(
      `Unhandled rejections detected during test run: ${unhandledRejections.length}`
    );
    for (const reason of unhandledRejections) {
      console.error(`  - ${reason && reason.stack ? reason.stack : reason}`);
    }
    process.exitCode = 1;
  }

  process.removeListener("unhandledRejection", onUnhandledRejection);
}

run().catch((err) => {
  console.error("Test runner crashed:", err);
  process.exitCode = 1;
});