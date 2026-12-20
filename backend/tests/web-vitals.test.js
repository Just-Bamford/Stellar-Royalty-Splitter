/**
 * POST /api/v1/metrics/web-vitals (#1609): frontend Core Web Vitals reach
 * Prometheus, and malformed or high-cardinality payloads are rejected.
 */
import { describe, test, expect, beforeEach } from "@jest/globals";
import express from "express";
import request from "supertest";
import { metricsRouter, parseWebVitalSample } from "../src/routes/metrics.js";
import { resetMetrics } from "../src/metrics.js";

const app = express();
app.use(express.json());
app.use("/api/v1/metrics", metricsRouter);

describe("POST /api/v1/metrics/web-vitals", () => {
  beforeEach(() => resetMetrics());

  test("records samples and exports them to Prometheus", async () => {
    const res = await request(app)
      .post("/api/v1/metrics/web-vitals")
      .send({
        metrics: [
          { name: "LCP", value: 2100, rating: "good", route: "/" },
          { name: "FID", value: 340, rating: "poor", route: "/dashboard" },
          { name: "CLS", value: 0.05, rating: "good", route: "/" },
          { name: "RENDER", value: 42, rating: "needs-improvement", route: "/", component: "EarningsDashboard" },
        ],
      });
    expect(res.status).toBe(204);

    const metrics = await request(app).get("/api/v1/metrics");
    expect(metrics.text).toMatch(/frontend_web_vital_milliseconds_count\{metric="LCP",rating="good",route="\/",component=""\} 1/);
    expect(metrics.text).toMatch(/frontend_cumulative_layout_shift_count\{rating="good",route="\/"\} 1/);
    expect(metrics.text).toMatch(/frontend_web_vitals_poor_total\{metric="FID",route="\/dashboard"\} 1/);
    expect(metrics.text).toMatch(/component="EarningsDashboard"/);
  });

  test.each([
    ["empty batch", { metrics: [] }],
    ["not an array", { metrics: "LCP" }],
    ["unknown metric", { metrics: [{ name: "FOO", value: 1, rating: "good", route: "/" }] }],
    ["bad rating", { metrics: [{ name: "LCP", value: 1, rating: "great", route: "/" }] }],
    ["negative value", { metrics: [{ name: "LCP", value: -1, rating: "good", route: "/" }] }],
    ["route with an id", { metrics: [{ name: "LCP", value: 1, rating: "good", route: "/tx/abc123/details" }] }],
    ["component on a non-render metric", { metrics: [{ name: "LCP", value: 1, rating: "good", route: "/", component: "App" }] }],
    ["too many samples", { metrics: Array.from({ length: 21 }, () => ({ name: "LCP", value: 1, rating: "good", route: "/" })) }],
  ])("400 for %s", async (_label, body) => {
    const res = await request(app).post("/api/v1/metrics/web-vitals").send(body);
    expect(res.status).toBe(400);
  });

  test("parseWebVitalSample keeps only known fields", () => {
    expect(parseWebVitalSample({ name: "TTFB", value: 120, rating: "good", route: "/other", extra: "x" })).toEqual({
      name: "TTFB",
      value: 120,
      rating: "good",
      route: "/other",
      component: "",
    });
  });
});
