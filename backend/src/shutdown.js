let isShuttingDown = false;

export function isServerShuttingDown() {
  return isShuttingDown;
}

export function shutdownMiddleware(req, res, next) {
  if (isShuttingDown) {
    res.set("Connection", "close");
    return res.status(503).json({
      error: "Service unavailable: server is shutting down",
    });
  }
  next();
}

export function createGracefulShutdownHandler({
  server,
  closeDatabase,
  logger,
  onShutdown,
  closeWebSocket,
  clearTimers,
  forceCloseWebSocket,
  exit = process.exit,
  timeoutMs = parseInt(process.env.SHUTDOWN_TIMEOUT_MS ?? "10000", 10),
}) {
  return function handleShutdown(signal) {
    if (isShuttingDown) {
      logger.info(`${signal} received while shutdown is already in progress`);
      return;
    }

    isShuttingDown = true;
    logger.info(`${signal} received - starting graceful shutdown`);

    let forceTimeout = null;
    let finished = false;

    const finish = (code) => {
      if (finished) return;
      finished = true;
      if (forceTimeout) {
        clearTimeout(forceTimeout);
        forceTimeout = null;
      }
      exit(code);
    };

    const cleanup = () => {
      try {
        if (clearTimers) clearTimers();
        if (onShutdown) onShutdown();
        closeDatabase();
        logger.info("Database connection closed");
      } catch (err) {
        logger.error("Error during shutdown cleanup", err);
      }
    };

    if (timeoutMs > 0) {
      forceTimeout = setTimeout(() => {
        logger.error(`Graceful shutdown timed out after ${timeoutMs}ms - forcing exit`);
        try {
          if (forceCloseWebSocket) forceCloseWebSocket();
          else if (closeWebSocket) closeWebSocket();
        } catch (err) {
          logger.error("Error while force closing WebSocket connections", err);
        }
        cleanup();
        finish(0);
      }, timeoutMs);
      if (typeof forceTimeout.unref === "function") {
        forceTimeout.unref();
      }
    }

    // Close WebSocket connections first with close code 1001 (going away)
    // so clients receive a close frame before the HTTP server is torn down.
    try {
      if (closeWebSocket) closeWebSocket(1001);
    } catch (wsErr) {
      logger.error("Error while closing WebSocket connections", wsErr);
    }

    server.close((serverErr) => {
      if (serverErr) {
        logger.error("Error while closing HTTP server", serverErr);
      } else {
        logger.info("HTTP server closed after pending requests completed");
      }

      cleanup();

      logger.info("Graceful shutdown complete");
      finish(serverErr ? 1 : 0);
    });
  };
}

export function resetShutdownStateForTests() {
  isShuttingDown = false;
}

