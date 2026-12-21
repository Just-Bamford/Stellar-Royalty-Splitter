/**
 * PWA installability and update flow (#1615).
 */
import { describe, test, expect, afterEach, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { applyUpdate, watchForUpdates } from "./registerServiceWorker";

const publicDir = path.resolve(__dirname, "../../public");

describe("web app manifest (#1615)", () => {
  const manifest = JSON.parse(readFileSync(path.join(publicDir, "manifest.json"), "utf8"));

  test("has the fields browsers need to offer installation", () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.start_url).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  test("lists 192px and 512px PNG icons, plus a maskable one, that exist", () => {
    const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    expect(manifest.icons.some((i: { purpose?: string }) => i.purpose === "maskable")).toBe(true);
    for (const icon of manifest.icons) {
      const file = path.join(publicDir, icon.src);
      expect(existsSync(file)).toBe(true);
      // PNG signature
      expect(readFileSync(file).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    }
  });

  test("index.html links the manifest and theme color", () => {
    const html = readFileSync(path.resolve(publicDir, "../index.html"), "utf8");
    expect(html).toContain('<link rel="manifest" href="/manifest.json"');
    expect(html).toContain('name="theme-color"');
  });

  test("the service worker pre-caches the manifest and icons", () => {
    const sw = readFileSync(path.join(publicDir, "service-worker.js"), "utf8");
    expect(sw).toContain('"/manifest.json"');
    for (const icon of manifest.icons) expect(sw).toContain(`"${icon.src}"`);
    expect(sw).toContain("srs-skip-waiting");
  });
});

type Listener = () => void;
function fakeRegistration(opts: { waiting?: boolean } = {}) {
  const listeners: Record<string, Listener[]> = {};
  const waitingWorker = { postMessage: vi.fn() };
  const reg = {
    waiting: opts.waiting ? waitingWorker : null,
    installing: null as null | { state: string; addEventListener: (t: string, l: Listener) => void },
    update: vi.fn(async () => undefined),
    addEventListener: (type: string, l: Listener) => {
      (listeners[type] ??= []).push(l);
    },
    fire: (type: string) => listeners[type]?.forEach((l) => l()),
  };
  return { reg, waitingWorker };
}

function setController(controller: object | null) {
  const swListeners: Record<string, Listener[]> = {};
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      controller,
      addEventListener: (t: string, l: Listener) => (swListeners[t] ??= []).push(l),
    },
  });
  return { fire: (t: string) => swListeners[t]?.forEach((l) => l()) };
}

describe("watchForUpdates (#1615)", () => {
  afterEach(() => {
    vi.useRealTimers();
    delete (navigator as Navigator & { serviceWorker?: unknown }).serviceWorker;
  });

  test("announces a worker that is already waiting on a controlled page", () => {
    setController({});
    const { reg } = fakeRegistration({ waiting: true });
    const onUpdate = vi.fn();
    const stop = watchForUpdates(reg as unknown as ServiceWorkerRegistration, onUpdate);
    expect(onUpdate).toHaveBeenCalledTimes(1);
    stop();
  });

  test("does not announce the first install (no controller yet)", () => {
    setController(null);
    const { reg } = fakeRegistration({ waiting: true });
    const onUpdate = vi.fn();
    watchForUpdates(reg as unknown as ServiceWorkerRegistration, onUpdate)();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  test("announces once when a new worker finishes installing", () => {
    setController({});
    const { reg, waitingWorker } = fakeRegistration();
    const onUpdate = vi.fn();
    const stop = watchForUpdates(reg as unknown as ServiceWorkerRegistration, onUpdate);
    expect(onUpdate).not.toHaveBeenCalled();

    const stateListeners: Listener[] = [];
    reg.installing = { state: "installing", addEventListener: (_t, l) => stateListeners.push(l) };
    reg.fire("updatefound");
    reg.installing.state = "installed";
    (reg as { waiting: unknown }).waiting = waitingWorker;
    stateListeners.forEach((l) => l());
    stateListeners.forEach((l) => l());
    expect(onUpdate).toHaveBeenCalledTimes(1);
    stop();
  });

  test("checks the server for a new version periodically", () => {
    vi.useFakeTimers();
    setController({});
    const { reg } = fakeRegistration();
    const stop = watchForUpdates(reg as unknown as ServiceWorkerRegistration, vi.fn(), 1000);
    vi.advanceTimersByTime(3000);
    expect(reg.update).toHaveBeenCalledTimes(3);
    stop();
  });

  test("applyUpdate asks the waiting worker to take over and reloads once", () => {
    const sw = setController({});
    const { reg, waitingWorker } = fakeRegistration({ waiting: true });
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, reload } });
    applyUpdate(reg as unknown as ServiceWorkerRegistration);
    expect(waitingWorker.postMessage).toHaveBeenCalledWith({ type: "srs-skip-waiting" });
    sw.fire("controllerchange");
    sw.fire("controllerchange");
    expect(reload).toHaveBeenCalledTimes(1);
    Object.defineProperty(window, "location", { configurable: true, value: original });
  });
});
