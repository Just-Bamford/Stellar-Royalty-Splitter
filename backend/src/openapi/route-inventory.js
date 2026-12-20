/**
 * Static route inventory for the OpenAPI spec (#1604).
 *
 * Reads src/index.js to find every router mount (`app.use("<prefix>", ..., someRouter)`)
 * and every direct `app.<method>("<path>")` route, then reads each router module
 * to find its `<router>.<method>("<path>")` declarations. The result is the list
 * of HTTP operations the server actually exposes, used to (a) fill gaps in the
 * hand-maintained spec and (b) fail CI when a route is undocumented.
 *
 * Static parsing (not importing the modules) keeps this side-effect free: route
 * modules open databases, start timers, and read secrets on import.
 *
 * Limitations, by design: routes declared with a RegExp path or registered
 * dynamically (loops, plugins) are not discovered; nested `router.use(path, sub)`
 * is followed one level deep for routers defined in the same file or imported.
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const METHODS = ["get", "post", "put", "patch", "delete"];

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** Map local identifiers to the module file they are imported from. */
export function parseImports(source, fromFile) {
  const map = new Map();
  const base = dirname(fromFile);
  const importRe = /import\s+([\s\S]*?)\s+from\s+["'](\.[^"']+)["']/g;
  let m;
  while ((m = importRe.exec(source))) {
    const clause = m[1];
    const file = resolve(base, m[2]);
    const defaultMatch = clause.match(/^([A-Za-z_$][\w$]*)/);
    if (defaultMatch && !clause.startsWith("{")) map.set(defaultMatch[1], { file, exported: "default" });
    const named = clause.match(/\{([\s\S]*?)\}/);
    if (named) {
      for (const part of named[1].split(",")) {
        const [orig, alias] = part.trim().split(/\s+as\s+/);
        if (orig) map.set((alias || orig).trim(), { file, exported: orig.trim() });
      }
    }
  }
  const requireRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*["'](\.[^"']+)["']\s*\)/g;
  while ((m = requireRe.exec(source))) {
    let file = resolve(base, m[2]);
    if (!file.endsWith(".js")) file += ".js";
    map.set(m[1], { file, exported: "default" });
  }
  return map;
}

/** Split a call's argument list at top-level commas. */
function splitArgs(argText) {
  const args = [];
  let depth = 0;
  let current = "";
  let quote = null;
  for (const ch of argText) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      args.push(current.trim());
      current = "";
    } else current += ch;
  }
  if (current.trim()) args.push(current.trim());
  return args;
}

/** Find `<receiver>.<fn>(` calls and return their raw argument text. */
function findCalls(source, receiver, fns) {
  const calls = [];
  const re = new RegExp(`\\b${receiver}\\s*\\.\\s*(${fns.join("|")})\\s*\\(`, "g");
  let m;
  while ((m = re.exec(source))) {
    let depth = 1;
    let i = re.lastIndex;
    let quote = null;
    for (; i < source.length && depth > 0; i++) {
      const ch = source[i];
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "(") depth++;
      else if (ch === ")") depth--;
    }
    calls.push({ fn: m[1], args: splitArgs(source.slice(re.lastIndex, i - 1)) });
  }
  return calls;
}

function literalPaths(arg) {
  if (!arg) return [];
  const single = arg.match(/^["'`]([^"'`$]*)["'`]$/);
  if (single) return [single[1]];
  const arr = arg.match(/^\[([\s\S]*)\]$/);
  if (arr) return splitArgs(arr[1]).flatMap(literalPaths);
  return [];
}

function joinPath(prefix, path) {
  const joined = `${prefix.replace(/\/$/, "")}/${path.replace(/^\//, "")}`.replace(/\/+/g, "/");
  return joined.length > 1 ? joined.replace(/\/$/, "") : joined;
}

function routerNamesIn(source) {
  const names = new Set();
  const re = /(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:express\s*\.\s*)?Router\s*\(/g;
  let m;
  while ((m = re.exec(source))) names.add(m[1]);
  return names;
}

const moduleCache = new Map();

/** Routes declared in one router module: [{ method, path }] relative to its mount point. */
export function routesInModule(file, exported = "default", depth = 0) {
  const key = `${file}#${exported}`;
  if (moduleCache.has(key)) return moduleCache.get(key);
  if (!existsSync(file)) return [];
  const raw = readFileSync(file, "utf8");
  const source = stripComments(raw);
  const names = routerNamesIn(source);
  let target = null;
  if (exported === "default") {
    const m = source.match(/export\s+default\s+([A-Za-z_$][\w$]*)/) || source.match(/module\.exports\s*=\s*([A-Za-z_$][\w$]*)/);
    target = m ? m[1] : [...names][0];
  } else {
    target = exported;
    // `export { router as fooRouter }` and `export const fooRouter = router`
    const aliasList = [...source.matchAll(/export\s*\{([^}]*)\}/g)].flatMap((m) => m[1].split(","));
    for (const part of aliasList) {
      const [orig, alias] = part.trim().split(/\s+as\s+/);
      if (alias?.trim() === exported && orig) target = orig.trim();
    }
    const reassigned = source.match(new RegExp(`export\\s+const\\s+${exported}\\s*=\\s*([A-Za-z_$][\\w$]*)\\s*;`));
    if (reassigned && names.has(reassigned[1])) target = reassigned[1];
  }
  const routes = [];
  if (!target) return routes;
  for (const { fn, args } of findCalls(source, target, [...METHODS, "all", "route", "use"])) {
    if (fn === "use") {
      if (depth > 1) continue;
      const paths = literalPaths(args[0]);
      const prefix = paths[0] ?? "/";
      const last = args[args.length - 1];
      if (!/^[A-Za-z_$][\w$]*$/.test(last ?? "")) continue;
      if (names.has(last) && last !== target) {
        for (const r of routesInModule(file, last, depth + 1)) routes.push({ ...r, path: joinPath(prefix, r.path) });
      } else {
        const imported = parseImports(source, file).get(last);
        if (imported) {
          for (const r of routesInModule(imported.file, imported.exported, depth + 1)) {
            routes.push({ ...r, path: joinPath(prefix, r.path) });
          }
        }
      }
      continue;
    }
    if (fn === "route") continue; // chained .route() forms are rare here; not parsed
    for (const p of literalPaths(args[0])) {
      if (fn === "all") continue;
      routes.push({ method: fn, path: p });
    }
  }
  moduleCache.set(key, routes);
  return routes;
}

/** Convert an Express path to an OpenAPI path template. Returns null when not representable. */
export function toOpenApiPath(expressPath) {
  if (/[*()?+]/.test(expressPath.replace(/:([A-Za-z_]\w*)\?/g, ":$1"))) return null;
  return expressPath.replace(/:([A-Za-z_]\w*)\??/g, "{$1}");
}

/**
 * Every operation mounted by src/index.js.
 * @returns {{ method: string, path: string, source: string }[]} absolute paths, sorted, de-duplicated
 */
export function collectMountedRoutes(indexFile = resolve(SRC_DIR, "index.js")) {
  const source = stripComments(readFileSync(indexFile, "utf8"));
  const imports = parseImports(source, indexFile);
  const seen = new Map();
  const add = (method, path, file) => {
    const openapiPath = toOpenApiPath(path);
    if (!openapiPath) return;
    const key = `${method.toUpperCase()} ${openapiPath}`;
    if (!seen.has(key)) seen.set(key, { method, path: openapiPath, source: file.replace(`${SRC_DIR}/`, "src/") });
  };

  for (const { args } of findCalls(source, "app", ["use"])) {
    const prefixes = literalPaths(args[0]);
    const last = args[args.length - 1];
    if (!/^[A-Za-z_$][\w$]*$/.test(last ?? "")) continue;
    const imported = imports.get(last);
    if (!imported) continue;
    const mountPoints = prefixes.length ? prefixes : ["/"];
    for (const r of routesInModule(imported.file, imported.exported)) {
      for (const prefix of mountPoints) add(r.method, joinPath(prefix, r.path), imported.file);
    }
  }
  for (const { fn, args } of findCalls(source, "app", METHODS)) {
    // app.post(path, writeLimiter) style calls only attach middleware; a real
    // handler is an inline function or a non-limiter identifier.
    const handlers = args.slice(1);
    const isHandler = handlers.some((h) => /=>|function\s*\(/.test(h));
    if (!isHandler) continue;
    for (const p of literalPaths(args[0])) add(fn, p, indexFile);
  }
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

/**
 * Prefixes each named limiter is mounted on in src/index.js, e.g.
 * { writeLimiter: ["/api/v1/initialize", ...], adminLimiter: ["/admin"] }.
 */
export function collectLimiterMounts(limiterNames, indexFile = resolve(SRC_DIR, "index.js")) {
  const source = stripComments(readFileSync(indexFile, "utf8"));
  const mounts = Object.fromEntries(limiterNames.map((n) => [n, []]));
  for (const { fn, args } of findCalls(source, "app", ["use", ...METHODS])) {
    const prefixes = literalPaths(args[0]);
    for (const arg of args.slice(1)) {
      if (!(arg in mounts)) continue;
      for (const p of prefixes) {
        // "/x/*" style paths are normalised to their prefix.
        mounts[arg].push({ prefix: p.replace(/\/\*$/, ""), method: fn === "use" ? null : fn });
      }
    }
  }
  return mounts;
}
