/**
 * Real-user performance monitoring (#1609).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const dispatch = vi.fn();
const isEnabled = vi.fn(() => true);
vi.mock("./analytics", () => ({ analytics: { dispatch, isEnabled } }));

const {
  PERFORMANCE_BUDGETS,
  rateMetric,
  routeLabel,
  computeCls,
  createRenderTracker,
  defaultReporter,
  startPerformanceMonitoring,
  _resetPerformanceMonitoring,
} = await import("./performance");
type PerformanceMetric = import("./performance").PerformanceMetric;

// Minimal PerformanceObserver stub that lets a test push entries by type.
const observers = new Map<string, (entries: PerformanceEntry[]) => void>();
class FakeObserver {
  static supportedEntryTypes = ["paint", "largest-contentful-paint", "layout-shift", "first-input", "event"];
  constructor(private cb: (list: { getEntries: () => PerformanceEntry[] }) => void) {}
  observe({ type }: { type: string }) {
    observers.set(type, (entries) => this.cb({ getEntries: () => entries }));
  }
  disconnect() {}
}
const emit = (type: string, entries: object[]) => observers.get(type)?.(entries as PerformanceEntry[]);

let sendBeacon: ReturnType<typeof vi.fn>;

beforeEach(() => {
  _resetPerformanceMonitoring();
  observers.clear();
  dispatch.mockClear();
  isEnabled.mockReturnValue(true);
  vi.stubGlobal("PerformanceObserver", FakeObserver);
  sendBeacon = vi.fn(() => true);
  Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: sendBeacon });
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  _resetPerformanceMonitoring();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("budgets and ratings", () => {
  it("rates against the Core Web Vitals thresholds", () => {
    expect(rateMetric("LCP", 2400)).toBe("good");
    expect(rateMetric("LCP", 3500)).toBe("needs-improvement");
    expect(rateMetric("LCP", 4100)).toBe("poor");
    expect(rateMetric("FID", 99)).toBe("good");
    expect(rateMetric("FID", 301)).toBe("poor");
    expect(rateMetric("CLS", 0.1)).toBe("good");
    expect(rateMetric("CLS", 0.2)).toBe("needs-improvement");
  });

  it("CI budgets match the issue's limits", () => {
    expect(PERFORMANCE_BUDGETS.LCP.good).toBe(2500);
    expect(PERFORMANCE_BUDGETS.LCP.ciMax).toBe(3000);
    expect(PERFORMANCE_BUDGETS.FID.ciMax).toBe(100);
    expect(PERFORMANCE_BUDGETS.CLS.ciMax).toBe(0.1);
  });

  it("reduces routes to a safe first segment", () => {
    expect(routeLabel("/")).toBe("/");
    expect(routeLabel("/dashboard?contract=C123")).toBe("/dashboard");
    expect(routeLabel("/Dashboard/history/abc")).toBe("/dashboard");
    expect(routeLabel("/GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVW")).toBe("/other");
  });
});

describe("computeCls", () => {
  it("takes the largest session window and ignores shifts after input", () => {
    expect(
      computeCls([
        { startTime: 0, value: 0.05, hadRecentInput: false },
        { startTime: 500, value: 0.05, hadRecentInput: false },
        { startTime: 700, value: 0.5, hadRecentInput: true },
        { startTime: 3000, value: 0.02, hadRecentInput: false },
      ])
    ).toBeCloseTo(0.1);
  });

  it("starts a new window after a 1s gap", () => {
    expect(
      computeCls([
        { startTime: 0, value: 0.04, hadRecentInput: false },
        { startTime: 1500, value: 0.03, hadRecentInput: false },
      ])
    ).toBeCloseTo(0.04);
  });
});

describe("defaultReporter", () => {
  const metric = (overrides: Partial<PerformanceMetric> = {}): PerformanceMetric => ({
    name: "LCP",
    value: 1800,
    rating: "good",
    route: "/",
    timestamp: 0,
    ...overrides,
  });

  it("records, logs and forwards to analytics", () => {
    defaultReporter(metric());
    expect(window.__SRS_PERF__?.metrics.LCP?.value).toBe(1800);
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining("[perf] LCP = 1800ms (good)"));
    expect(dispatch).toHaveBeenCalledWith(
      "web_vital",
      expect.objectContaining({ metric: "LCP", value: 1800, rating: "good", route: "/" })
    );
  });

  it("warns on poor metrics", () => {
    defaultReporter(metric({ name: "FID", value: 400, rating: "poor" }));
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("FID = 400ms (poor)"));
  });

  it("batches samples into one anonymous beacon", async () => {
    for (let i = 0; i < 10; i += 1) defaultReporter(metric({ value: 1000 + i }));
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    const [url, blob] = sendBeacon.mock.calls[0] as [string, Blob];
    expect(url).toBe("/api/v1/metrics/web-vitals");
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    const body = JSON.parse(text);
    expect(body.metrics).toHaveLength(10);
    expect(Object.keys(body.metrics[0]).sort()).toEqual(["name", "rating", "route", "value"]);
  });

  it("sends nothing unless the user allowed tracking", () => {
    isEnabled.mockReturnValue(false);
    for (let i = 0; i < 10; i += 1) defaultReporter(metric());
    expect(sendBeacon).not.toHaveBeenCalled();
  });
});

describe("startPerformanceMonitoring", () => {
  it("reports FCP and FID as they happen, and LCP/CLS when the page is hidden", () => {
    const report = vi.fn();
    startPerformanceMonitoring(report);

    emit("paint", [{ name: "first-contentful-paint", startTime: 900 }]);
    emit("first-input", [{ startTime: 2000, processingStart: 2040 }]);
    emit("largest-contentful-paint", [{ startTime: 1200 }, { startTime: 2100 }]);
    emit("layout-shift", [{ startTime: 100, value: 0.03, hadRecentInput: false }]);

    expect(report).toHaveBeenCalledWith(expect.objectContaining({ name: "FCP", value: 900, rating: "good" }));
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ name: "FID", value: 40, rating: "good" }));

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });

    expect(report).toHaveBeenCalledWith(expect.objectContaining({ name: "LCP", value: 2100, rating: "good" }));
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ name: "CLS", value: 0.03, rating: "good" }));
  });

  it("is a no-op without PerformanceObserver support", () => {
    vi.stubGlobal("PerformanceObserver", undefined);
    const report = vi.fn();
    expect(() => startPerformanceMonitoring(report)()).not.toThrow();
  });
});

describe("createRenderTracker", () => {
  it("reports only renders slower than one frame", () => {
    const report = vi.fn();
    const track = createRenderTracker(report);
    track("Fast", "update", 8);
    track("EarningsDashboard", "update", 64);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ name: "RENDER", value: 64, rating: "poor", component: "EarningsDashboard" })
    );
  });
});
