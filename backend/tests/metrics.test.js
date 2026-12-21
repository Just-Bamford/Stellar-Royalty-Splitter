import { describe, test, expect, beforeEach } from "@jest/globals";
import request from "supertest";
import express from "express";

import { readFileSync } from "fs";
import { metricsRouter } from "../src/routes/metrics.js";
import { httpMetricsMiddleware } from "../src/middleware/http-metrics.js";
import {
  recordCollaboratorPayout,
  recordDistributionOutcomeMetric,
  recordRpcRetry,
  recordDistributeCall,
  recordHorizonResponseTime,
  recordHttpRequest,
  recordTransactionFailure,
  recordTransactionSuccess,
  resetMetrics,
} from "../src/metrics.js";

const app = express();
app.use("/metrics", metricsRouter);

describe("GET /metrics", () => {
  beforeEach(() => resetMetrics());

  test("returns Prometheus text metrics", async () => {
    recordDistributeCall();
    recordTransactionSuccess();
    recordTransactionFailure();
    recordHorizonResponseTime(20);
    recordHorizonResponseTime(40);
    recordHttpRequest("GET", "/health", 200, 25);

    const res = await request(app).get("/metrics");

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/plain/);
    expect(res.text).toContain("stellar_distribute_calls_total 1");
    expect(res.text).toContain("stellar_transactions_successful_total 1");
    expect(res.text).toContain("stellar_transactions_failed_total 1");
    expect(res.text).toContain("stellar_horizon_response_time_average_ms 30");
    expect(res.text).toContain('http_requests_total{method="GET",route="/health",status="200"} 1');
    expect(res.text).toContain('http_request_duration_seconds_count{method="GET",route="/health",status="200"} 1');
  });
});

describe("HTTP telemetry (#1632)", () => {
  const telemetryApp = express();
  telemetryApp.use(httpMetricsMiddleware);
  telemetryApp.get("/api/v1/things/:id", (req, res) => res.json({ id: req.params.id }));
  telemetryApp.post("/api/v1/things", (_req, res) => res.status(201).json({}));
  telemetryApp.get("/api/v1/broken", (_req, res) => res.status(500).json({}));
  telemetryApp.use("/metrics", metricsRouter);

  beforeEach(() => resetMetrics());

  test("records request count, duration and status per matched route", async () => {
    await request(telemetryApp).get("/api/v1/things/abc");
    await request(telemetryApp).get("/api/v1/things/def");
    await request(telemetryApp).post("/api/v1/things");
    await request(telemetryApp).get("/api/v1/broken");

    const res = await request(telemetryApp).get("/metrics");

    // Route label is the Express pattern, never the raw id, so series do not explode.
    expect(res.text).toContain('http_requests_total{method="GET",route="/api/v1/things/:id",status="200"} 2');
    expect(res.text).toContain('http_requests_total{method="POST",route="/api/v1/things",status="201"} 1');
    expect(res.text).toContain('http_requests_total{method="GET",route="/api/v1/broken",status="500"} 1');
    expect(res.text).toMatch(
      /http_request_duration_seconds_count\{method="GET",route="\/api\/v1\/things\/:id",status="200"\} 2/
    );
  });

  test("unmatched requests are counted under the unmatched route label", async () => {
    await request(telemetryApp).get("/api/v1/does-not-exist");
    const res = await request(telemetryApp).get("/metrics");
    expect(res.text).toContain('route="unmatched",status="404"');
  });

  test("business events are exported in Prometheus format", async () => {
    recordDistributionOutcomeMetric("confirmed");
    recordDistributionOutcomeMetric("failed");
    recordCollaboratorPayout("CONTRACT_A", "GCOLLABORATOR", 10);
    recordRpcRetry("simulate", "attempt");
    recordRpcRetry("simulate", "exhausted");

    const res = await request(telemetryApp).get("/metrics");

    expect(res.text).toContain('stellar_distributions_total{outcome="confirmed"} 1');
    expect(res.text).toContain('stellar_distributions_total{outcome="failed"} 1');
    expect(res.text).toContain("stellar_collaborator_payouts_total");
    expect(res.text).toContain('stellar_rpc_retries_total{operationType="simulate"');
  });

  test("alert rules cover error rate above 5% and p99 latency above 5s", () => {
    const rules = readFileSync(
      new URL("../../monitoring/royalty-splitter-alerts.yml", import.meta.url),
      "utf8"
    );
    expect(rules).toMatch(/expr: sum\(rate\(http_requests_total\{status=~"5\.\."\}\[5m\]\)\) \/ sum\(rate\(http_requests_total\[5m\]\)\) > 0\.05/);
    expect(rules).toMatch(/histogram_quantile\(0\.99, .*http_request_duration_seconds_bucket\[5m\]\)\)\) > 5/);
  });
});
