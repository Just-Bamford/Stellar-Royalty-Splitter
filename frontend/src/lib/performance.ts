/**
 * Real-user performance monitoring (#1609).
 *
 * Measures Core Web Vitals (LCP, FID, CLS, plus INP, FCP and TTFB), the full
 * page load time and slow component renders, using the browser's
 * PerformanceObserver API directly (no extra dependency). Every metric is:
 *
 * 1. rated against PERFORMANCE_BUDGETS ("good" / "needs-improvement" / "poor"),
 * 2. logged to the console (a warning when it is poor),
 * 3. sent to monitoring, for users who allowed tracking
 *    (Preferences > dataPrivacy.allowTracking, opt-in per #1238): batched to
 *    the backend's Prometheus endpoint (POST /api/v1/metrics/web-vitals) and
 *    to the analytics pipeline as a `web_vital` event,
 * 4. kept in `window.__SRS_PERF__`, which the CI performance budget test
 *    (`npm run test:perf`) reads.
 *
 * Steps 1, 2 and 4 always run locally; nothing leaves the browser without
 * consent. What is sent is a metric name, a number, a rating and the route's
 * first path segment: no ids, addresses or session identifiers.
 */

import { analytics } from "./analytics";
import budgets from "./performance-budget.json";

export type MetricName = "LCP" | "FID" | "CLS" | "INP" | "FCP" | "TTFB" | "PAGE_LOAD" | "RENDER";
export type MetricRating = "good" | "needs-improvement" | "poor";

export interface PerformanceMetric {
  name: MetricName;
  value: number;
  rating: MetricRating;
  /** First path segment only ("/", "/dashboard"), never ids or query strings. */
  route: string;
  /** For RENDER: the profiled component id. */
  component?: string;
  timestamp: number;
}

/**
 * Budgets, shared with the CI budget test through performance-budget.json:
 * `good` is the Core Web Vitals "good" threshold, `poor` the point past which
 * the experience is poor. CI fails when a lab measurement exceeds `ciMax`
 * (see e2e/web-vitals.spec.ts).
 */
export const PERFORMANCE_BUDGETS = budgets as Record<MetricName, { good: number; poor: number; ciMax: number }>;

export function rateMetric(name: MetricName, value: number): MetricRating {
  const budget = PERFORMANCE_BUDGETS[name];
  if (value <= budget.good) return "good";
  if (value <= budget.poor) return "needs-improvement";
  return "poor";
}

/** Reduces a pathname to its first segment so no ids or addresses leak. */
export function routeLabel(pathname: string): string {
  const first = pathname.split(/[?#]/)[0].split("/").filter(Boolean)[0];
  if (!first) return "/";
  return /^[a-z][a-z0-9-]{0,31}$/i.test(first) ? `/${first.toLowerCase()}` : "/other";
}

export type MetricReporter = (metric: PerformanceMetric) => void;

export interface PerfSnapshot {
  metrics: Partial<Record<MetricName, PerformanceMetric>>;
  slowRenders: { component: string; duration: number }[];
}

declare global {
  interface Window {
    __SRS_PERF__?: PerfSnapshot;
  }
}

const BEACON_URL = (import.meta.env?.VITE_PERF_BEACON_URL as string | undefined) ?? "/api/v1/metrics/web-vitals";

function snapshot(): PerfSnapshot {
  if (typeof window === "undefined") return { metrics: {}, slowRenders: [] };
  window.__SRS_PERF__ ??= { metrics: {}, slowRenders: [] };
  return window.__SRS_PERF__;
}

let pendingBeacon: PerformanceMetric[] = [];

function flushBeacon(): void {
  if (pendingBeacon.length === 0 || !BEACON_URL || typeof navigator === "undefined") return;
  // Opt-in only: drop queued samples unless the user allows tracking.
  if (!analytics.isEnabled?.()) {
    pendingBeacon = [];
    return;
  }
  const body = JSON.stringify({
    metrics: pendingBeacon.map(({ name, value, rating, route, component }) => ({
      name,
      value: Math.round(value * 1000) / 1000,
      rating,
      route,
      ...(component ? { component } : {}),
    })),
  });
  pendingBeacon = [];
  try {
    const blob = new Blob([body], { type: "application/json" });
    if (typeof navigator.sendBeacon === "function" && navigator.sendBeacon(BEACON_URL, blob)) return;
    void fetch(BEACON_URL, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json" },
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Monitoring must never break the app.
  }
}

/** Default reporter: log, record, forward to analytics and queue for the beacon. */
export const defaultReporter: MetricReporter = (metric) => {
  const snap = snapshot();
  if (metric.name === "RENDER") {
    snap.slowRenders.push({ component: metric.component ?? "unknown", duration: metric.value });
    if (snap.slowRenders.length > 50) snap.slowRenders.shift();
  } else {
    snap.metrics[metric.name] = metric;
  }

  const unit = metric.name === "CLS" ? "" : "ms";
  const message = `[perf] ${metric.name}${metric.component ? ` (${metric.component})` : ""} = ${
    Math.round(metric.value * 1000) / 1000
  }${unit} (${metric.rating})`;
  if (metric.rating === "poor") console.warn(message);
  else console.info(message);

  analytics.dispatch("web_vital", {
    metric: metric.name,
    value: Math.round(metric.value * 1000) / 1000,
    rating: metric.rating,
    route: metric.route,
    component: metric.component ?? null,
  });

  pendingBeacon.push(metric);
  if (pendingBeacon.length >= 10) flushBeacon();
};

function makeMetric(name: MetricName, value: number, extra: Partial<PerformanceMetric> = {}): PerformanceMetric {
  return {
    name,
    value,
    rating: rateMetric(name, value),
    route: routeLabel(typeof location !== "undefined" ? location.pathname : "/"),
    timestamp: Date.now(),
    ...extra,
  };
}

function observe(type: string, callback: (entries: PerformanceEntry[]) => void): PerformanceObserver | null {
  if (typeof PerformanceObserver === "undefined") return null;
  if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return null;
  try {
    const observer = new PerformanceObserver((list) => callback(list.getEntries()));
    observer.observe({ type, buffered: true } as PerformanceObserverInit);
    return observer;
  } catch {
    return null;
  }
}

interface LayoutShiftEntry extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
}

interface EventTimingEntry extends PerformanceEntry {
  processingStart: number;
  interactionId?: number;
}

/**
 * CLS as defined by Core Web Vitals: the largest "session window" of layout
 * shifts (shifts less than 1 s apart, window at most 5 s), ignoring shifts
 * right after user input.
 */
export function computeCls(entries: { startTime: number; value: number; hadRecentInput: boolean }[]): number {
  let max = 0;
  let windowValue = 0;
  let windowStart = 0;
  let last = -Infinity;
  for (const entry of entries) {
    if (entry.hadRecentInput) continue;
    if (entry.startTime - last > 1000 || entry.startTime - windowStart > 5000) {
      windowValue = 0;
      windowStart = entry.startTime;
    }
    windowValue += entry.value;
    last = entry.startTime;
    max = Math.max(max, windowValue);
  }
  return max;
}

let monitoring: { stop: () => void } | null = null;

/**
 * Starts observing. Safe to call more than once (later calls are no-ops) and
 * in environments without the Performance APIs (it simply records nothing).
 * Returns a function that stops observing and flushes final values.
 */
export function startPerformanceMonitoring(report: MetricReporter = defaultReporter): () => void {
  if (monitoring) return monitoring.stop;
  if (typeof window === "undefined") return () => {};

  const observers: (PerformanceObserver | null)[] = [];
  const shifts: LayoutShiftEntry[] = [];
  let lcp = 0;
  let inp = 0;
  let finalized = false;

  observers.push(
    observe("paint", (entries) => {
      const fcp = entries.find((entry) => entry.name === "first-contentful-paint");
      if (fcp) report(makeMetric("FCP", fcp.startTime));
    })
  );
  observers.push(
    observe("largest-contentful-paint", (entries) => {
      const last = entries[entries.length - 1];
      if (last) lcp = last.startTime;
    })
  );
  observers.push(
    observe("layout-shift", (entries) => {
      shifts.push(...(entries as LayoutShiftEntry[]));
    })
  );
  observers.push(
    observe("first-input", (entries) => {
      const first = entries[0] as EventTimingEntry | undefined;
      if (first) report(makeMetric("FID", first.processingStart - first.startTime));
    })
  );
  observers.push(
    observe("event", (entries) => {
      for (const entry of entries as EventTimingEntry[]) {
        if (entry.interactionId) inp = Math.max(inp, entry.duration);
      }
    })
  );

  const reportNavigation = () => {
    const nav = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (!nav) return;
    report(makeMetric("TTFB", nav.responseStart));
    if (nav.loadEventEnd > 0) report(makeMetric("PAGE_LOAD", nav.loadEventEnd));
  };
  if (document.readyState === "complete") setTimeout(reportNavigation, 0);
  else window.addEventListener("load", () => setTimeout(reportNavigation, 0), { once: true });

  // LCP, CLS and INP are final once the page is hidden (tab switch, close).
  const finalize = () => {
    if (finalized) return;
    finalized = true;
    if (lcp > 0) report(makeMetric("LCP", lcp));
    report(makeMetric("CLS", computeCls(shifts)));
    if (inp > 0) report(makeMetric("INP", inp));
    flushBeacon();
  };
  const onHidden = () => {
    if (document.visibilityState === "hidden") finalize();
  };
  document.addEventListener("visibilitychange", onHidden);
  window.addEventListener("pagehide", finalize);

  // Keep a live view for tests and dashboards before the page is hidden.
  const live = setInterval(() => {
    const snap = snapshot();
    if (lcp > 0) snap.metrics.LCP = makeMetric("LCP", lcp);
    snap.metrics.CLS = makeMetric("CLS", computeCls(shifts));
    if (inp > 0) snap.metrics.INP = makeMetric("INP", inp);
  }, 500);

  const stop = () => {
    finalize();
    clearInterval(live);
    document.removeEventListener("visibilitychange", onHidden);
    window.removeEventListener("pagehide", finalize);
    for (const observer of observers) observer?.disconnect();
    monitoring = null;
  };
  monitoring = { stop };
  return stop;
}

/**
 * React <Profiler> onRender callback: reports commits slower than the
 * RENDER budget (one 60 fps frame) for the given component tree.
 */
export function createRenderTracker(report: MetricReporter = defaultReporter) {
  return (id: string, _phase: string, actualDuration: number) => {
    if (actualDuration <= PERFORMANCE_BUDGETS.RENDER.good) return;
    report(makeMetric("RENDER", actualDuration, { component: id }));
  };
}

/** Test hook: forget state between tests. */
export function _resetPerformanceMonitoring(): void {
  monitoring?.stop();
  monitoring = null;
  pendingBeacon = [];
  if (typeof window !== "undefined") delete window.__SRS_PERF__;
}
