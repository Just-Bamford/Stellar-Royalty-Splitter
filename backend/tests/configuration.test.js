/**
 * Configuration precedence, validation and runtime overrides (#1618).
 */
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import request from "supertest";
import {
  CONFIG_OPTIONS,
  ConfigValidationError,
  createConfigManager,
  readConfigFile,
} from "../src/config/index.js";
import { createAdminConfigRouter } from "../src/routes/admin-config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** In-memory stand-in for the app_config / app_config_history tables. */
function memoryStore(initial = {}) {
  const values = new Map(Object.entries(initial));
  const history = [];
  return {
    values,
    history,
    load: () => new Map(values),
    save: (key, value, actor, reason, previous) => {
      values.set(key, value);
      history.push({ key, oldValue: previous ?? null, newValue: value, actor, reason: reason ?? null });
    },
    remove: (key, actor, reason, previous) => {
      values.delete(key);
      history.push({ key, oldValue: previous ?? null, newValue: null, actor, reason: reason ?? null });
    },
  };
}

describe("configuration precedence", () => {
  test("defaults apply when nothing else is set", () => {
    const cfg = createConfigManager({ env: {}, fileValues: {}, store: memoryStore() });
    expect(cfg.get("RATE_LIMIT_MAX")).toBe(100);
    expect(cfg.get("PORT")).toBe(3001);
    const result = cfg.validate();
    expect(result.ok).toBe(true);
    expect(result.sources.RATE_LIMIT_MAX).toBe("default");
  });

  test("env > database > file > default", () => {
    const store = memoryStore({ RATE_LIMIT_MAX: 300 });
    const file = { RATE_LIMIT_MAX: 200, RATE_LIMIT_AUTH_MAX: 2000 };

    const withEnv = createConfigManager({ env: { RATE_LIMIT_MAX: "400" }, fileValues: file, store });
    expect(withEnv.get("RATE_LIMIT_MAX")).toBe(400);
    expect(withEnv.validate().sources.RATE_LIMIT_MAX).toBe("env");

    const noEnv = createConfigManager({ env: {}, fileValues: file, store });
    expect(noEnv.get("RATE_LIMIT_MAX")).toBe(300);
    expect(noEnv.validate().sources.RATE_LIMIT_MAX).toBe("database");
    expect(noEnv.get("RATE_LIMIT_AUTH_MAX")).toBe(2000);
    expect(noEnv.validate().sources.RATE_LIMIT_AUTH_MAX).toBe("file");
  });

  test("database overrides only apply to runtime options", () => {
    const cfg = createConfigManager({ env: {}, fileValues: {}, store: memoryStore({ PORT: 9999 }) });
    expect(cfg.get("PORT")).toBe(3001);
  });

  test("an empty environment variable counts as unset", () => {
    const cfg = createConfigManager({ env: { RATE_LIMIT_MAX: "" }, fileValues: {}, store: memoryStore() });
    expect(cfg.get("RATE_LIMIT_MAX")).toBe(100);
  });

  test("a store that cannot be read (table not migrated yet) means no overrides", () => {
    const broken = { load: () => { throw new Error("no such table: app_config"); } };
    const cfg = createConfigManager({ env: {}, fileValues: {}, store: broken });
    expect(cfg.get("RATE_LIMIT_MAX")).toBe(100);
  });
});

describe("startup validation", () => {
  test.each([
    [{ PORT: "not-a-port" }, "PORT"],
    [{ PORT: "70000" }, "PORT"],
    [{ RATE_LIMIT_MAX: "0" }, "RATE_LIMIT_MAX"],
    [{ LOG_LEVEL: "loud" }, "LOG_LEVEL"],
    [{ HORIZON_URL: "not a url" }, "HORIZON_URL"],
    [{ MAX_REQUEST_BODY_SIZE: "huge" }, "MAX_REQUEST_BODY_SIZE"],
    [{ KEEP_ALIVE_TIMEOUT_MS: "50000", HEADERS_TIMEOUT_MS: "40000" }, "HEADERS_TIMEOUT_MS"],
  ])("rejects %o", (env, key) => {
    const result = createConfigManager({ env, fileValues: {}, store: memoryStore() }).validate();
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.startsWith(key) && e.includes("from env"))).toBe(true);
  });

  test("accepts LOG_LEVEL in any case, like the logger", () => {
    const cfg = createConfigManager({ env: { LOG_LEVEL: "DEBUG" }, fileValues: {}, store: memoryStore() });
    expect(cfg.validate().ok).toBe(true);
    expect(cfg.get("LOG_LEVEL")).toBe("debug");
  });

  test("rejects unknown keys and bad values in the config file", () => {
    const result = createConfigManager({ env: {}, fileValues: { RATE_LIMT_MAX: 5, PORT: -1 }, store: memoryStore() }).validate();
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        "RATE_LIMT_MAX: unknown option in config file",
        expect.stringMatching(/^PORT \(from file\)/),
      ]),
    );
  });

  test("reads the JSON config file and reports malformed files", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "srs-config-"));
    const good = path.join(dir, "good.json");
    const bad = path.join(dir, "bad.json");
    fs.writeFileSync(good, JSON.stringify({ RATE_LIMIT_MAX: 250 }));
    fs.writeFileSync(bad, "{ not json");
    expect(readConfigFile(good)).toEqual({ RATE_LIMIT_MAX: 250 });
    expect(readConfigFile(path.join(dir, "missing.json"))).toEqual({});
    expect(() => readConfigFile(bad)).toThrow(ConfigValidationError);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("runtime overrides", () => {
  test("take effect immediately and are recorded with actor and reason", () => {
    const store = memoryStore();
    const cfg = createConfigManager({ env: {}, fileValues: {}, store });
    const result = cfg.setOverride("RATE_LIMIT_MAX", "250", { actor: "role:admin", reason: "launch" });
    expect(result).toEqual({ key: "RATE_LIMIT_MAX", value: 250, source: "database", shadowedByEnv: false });
    expect(cfg.get("RATE_LIMIT_MAX")).toBe(250);
    expect(store.history).toEqual([{ key: "RATE_LIMIT_MAX", oldValue: null, newValue: 250, actor: "role:admin", reason: "launch" }]);

    cfg.clearOverride("RATE_LIMIT_MAX", { actor: "role:admin" });
    expect(cfg.get("RATE_LIMIT_MAX")).toBe(100);
    expect(store.history[1]).toMatchObject({ oldValue: 250, newValue: null });
  });

  test("are validated and limited to runtime options", () => {
    const cfg = createConfigManager({ env: {}, fileValues: {}, store: memoryStore() });
    expect(() => cfg.setOverride("RATE_LIMIT_MAX", -5)).toThrow(ConfigValidationError);
    expect(() => cfg.setOverride("PORT", 4000)).toThrow(/redeploying/);
    expect(() => cfg.setOverride("NOPE", 1)).toThrow(/unknown option/);
  });

  test("report when the environment still wins", () => {
    const cfg = createConfigManager({ env: { RATE_LIMIT_MAX: "50" }, fileValues: {}, store: memoryStore() });
    expect(cfg.setOverride("RATE_LIMIT_MAX", 500)).toMatchObject({ value: 50, source: "env", shadowedByEnv: true });
  });
});

describe("admin configuration API", () => {
  const TOKEN = "test-admin-token-1618";
  let previousToken;
  beforeAll(() => {
    previousToken = process.env.ADMIN_ROTATE_TOKEN;
    process.env.ADMIN_ROTATE_TOKEN = TOKEN;
  });
  afterAll(() => {
    if (previousToken === undefined) delete process.env.ADMIN_ROTATE_TOKEN;
    else process.env.ADMIN_ROTATE_TOKEN = previousToken;
  });

  function appWith(manager) {
    const app = express();
    app.use(express.json());
    app.use("/admin/config", createAdminConfigRouter(manager));
    return app;
  }
  const auth = { Authorization: `Bearer ${TOKEN}` };

  test("requires admin credentials", async () => {
    const app = appWith(createConfigManager({ env: {}, fileValues: {}, store: memoryStore() }));
    const res = await request(app).get("/admin/config");
    expect(res.status).toBeGreaterThanOrEqual(401);
    expect(res.status).toBeLessThan(404);
  });

  test("lists options with sources and redacts secrets", async () => {
    const manager = createConfigManager({ env: { ADMIN_ROTATE_TOKEN: "s3cret" }, fileValues: {}, store: memoryStore() });
    const res = await request(appWith(manager)).get("/admin/config").set(auth);
    expect(res.status).toBe(200);
    expect(res.body.precedence).toEqual(["env", "database", "file", "default"]);
    const secret = res.body.options.find((o) => o.key === "ADMIN_ROTATE_TOKEN");
    expect(secret.value).toBe("[redacted]");
    expect(JSON.stringify(res.body)).not.toContain("s3cret");
    expect(res.body.options.find((o) => o.key === "RATE_LIMIT_MAX")).toMatchObject({ value: 100, source: "default", runtime: true });
  });

  test("updates and clears a runtime option", async () => {
    const store = memoryStore();
    const manager = createConfigManager({ env: {}, fileValues: {}, store });
    const app = appWith(manager);

    const put = await request(app).put("/admin/config/RATE_LIMIT_MAX").set(auth).send({ value: 150, reason: "test" });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ value: 150, source: "database" });
    expect(manager.get("RATE_LIMIT_MAX")).toBe(150);

    const del = await request(app).delete("/admin/config/RATE_LIMIT_MAX").set(auth).send({});
    expect(del.status).toBe(200);
    expect(del.body).toMatchObject({ value: 100, source: "default" });
    expect(store.history).toHaveLength(2);
  });

  test("rejects invalid values and startup-only options", async () => {
    const app = appWith(createConfigManager({ env: {}, fileValues: {}, store: memoryStore() }));
    expect((await request(app).put("/admin/config/RATE_LIMIT_MAX").set(auth).send({ value: 0 })).status).toBe(400);
    expect((await request(app).put("/admin/config/PORT").set(auth).send({ value: 4000 })).status).toBe(400);
    expect((await request(app).put("/admin/config/RATE_LIMIT_MAX").set(auth).send({})).status).toBe(400);
  });
});

describe("documentation", () => {
  test("every option is documented in docs/CONFIGURATION.md", () => {
    const doc = fs.readFileSync(path.join(__dirname, "..", "docs", "CONFIGURATION.md"), "utf8");
    for (const option of CONFIG_OPTIONS) {
      expect(doc).toContain(`\`${option.key}\``);
    }
  });
});
