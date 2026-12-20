import { Router } from "express";
import { prometheusMetrics, recordWebVital } from "../metrics.js";

export const metricsRouter = Router();

metricsRouter.get("/", async (_req, res) => {
  try {
    const body = await prometheusMetrics();
    res.type("text/plain; version=0.0.04; charset=utf-8").send(body);
  } catch (err) {
    res.status(500).type("text/plain").send("failed to serialize metrics");
  }
});

// ── Frontend real-user performance metrics (#1609) ───────────────────────────
// The browser beacons Core Web Vitals here; they are exported to Prometheus
// (frontend_web_vital_milliseconds, frontend_cumulative_layout_shift,
// frontend_web_vitals_poor_total). Payloads are numbers plus bounded labels,
// validated strictly so label cardinality cannot be inflated by clients.
const WEB_VITAL_NAMES = new Set(["LCP", "FID", "CLS", "INP", "FCP", "TTFB", "PAGE_LOAD", "RENDER"]);
const WEB_VITAL_RATINGS = new Set(["good", "needs-improvement", "poor"]);
const ROUTE_LABEL = /^\/(?:[a-z][a-z0-9-]{0,31})?$/;
const COMPONENT_LABEL = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/;
const MAX_SAMPLES = 20;

/** Returns a clean sample or null if anything is out of bounds. */
export function parseWebVitalSample(raw) {
  if (!raw || typeof raw !== "object") return null;
  const { name, value, rating, route, component } = raw;
  if (!WEB_VITAL_NAMES.has(name) || !WEB_VITAL_RATINGS.has(rating)) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  if (value > (name === "CLS" ? 100 : 600_000)) return null;
  if (typeof route !== "string" || !(ROUTE_LABEL.test(route) || route === "/other")) return null;
  if (component !== undefined && (name !== "RENDER" || typeof component !== "string" || !COMPONENT_LABEL.test(component))) {
    return null;
  }
  return { name, value, rating, route, component: name === "RENDER" ? component ?? "unknown" : "" };
}

metricsRouter.post("/web-vitals", (req, res) => {
  const samples = req.body?.metrics;
  if (!Array.isArray(samples) || samples.length === 0 || samples.length > MAX_SAMPLES) {
    return res.status(400).json({ error: `metrics must be an array of 1-${MAX_SAMPLES} samples` });
  }
  const parsed = samples.map(parseWebVitalSample);
  if (parsed.some((sample) => sample === null)) {
    return res.status(400).json({ error: "invalid metric sample" });
  }
  for (const sample of parsed) recordWebVital(sample);
  return res.status(204).end();
});
