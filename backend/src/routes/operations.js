/**
 * Long-running operation progress (#1633).
 *
 * GET /api/v1/operations/:id/progress
 *   Polling fallback. Returns the current snapshot: status, percent, ETA,
 *   and the client timeout (expected duration + buffer).
 *
 * GET /api/v1/operations/:id/stream
 *   Server-Sent Events. Sends a `progress` event every PROGRESS_INTERVAL_MS
 *   (5 s by default, which doubles as the keep-alive for proxies), then one
 *   `done` event when the operation finishes. If the operation is still
 *   running past its client timeout, the stream sends a `timeout` event and closes.
 *
 * Operations owned by a user (req.user from the API key) are only visible to
 * that user. Unknown and not-owned ids both return 404.
 */

import { Router } from "express";
import { sendError } from "../error-response.js";
import { defaultOperationRegistry, PROGRESS_INTERVAL_MS } from "../operations.js";

export function createOperationsRouter({
  registry = defaultOperationRegistry,
  progressIntervalMs = PROGRESS_INTERVAL_MS,
} = {}) {
  const router = Router();

  function findVisible(req, res) {
    const id = req.params.id;
    if (!registry.get(id) || !registry.canView(id, req.user?.id)) {
      sendError(res, 404, "operation_not_found", "Operation not found");
      return null;
    }
    return id;
  }

  router.get("/:id/progress", (req, res) => {
    const id = findVisible(req, res);
    if (id === null) return;
    res.set("Cache-Control", "no-store").json(registry.snapshot(id));
  });

  router.get("/:id/stream", (req, res) => {
    const id = findVisible(req, res);
    if (id === null) return;

    res.status(200);
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    res.write(`retry: ${progressIntervalMs}\n\n`);

    let timer = null;
    let closed = false;

    const send = (event, data) => {
      if (closed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      res.flush?.();
    };

    const finish = () => {
      closed = true;
      if (timer) clearInterval(timer);
      res.end();
    };

    const tick = () => {
      const snap = registry.snapshot(id);
      if (!snap) return finish();
      if (snap.status !== "running") {
        send("done", snap);
        return finish();
      }
      const elapsedMs = registry.now() - Date.parse(snap.startedAt);
      if (elapsedMs > snap.clientTimeoutMs) {
        send("timeout", snap);
        return finish();
      }
      send("progress", snap);
    };

    res.on("close", () => {
      closed = true;
      if (timer) clearInterval(timer);
    });

    tick();
    if (!closed) timer = setInterval(tick, progressIntervalMs);
  });

  return router;
}

export const operationsRouter = createOperationsRouter();
