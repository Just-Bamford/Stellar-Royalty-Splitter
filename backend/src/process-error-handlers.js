/**
 * Process-level error handling for the API server.
 *
 * An unhandled promise rejection or an uncaught exception leaves the process
 * in an unknown state. Both are logged with their stack trace and context, then
 * the server shuts down through the same graceful path used for SIGTERM
 * (close the HTTP server, close the database pool, exit non-zero).
 */

export function createProcessErrorHandlers({ processRef = process, logger, shutdown }) {
  const describe = (error) => ({
    message: error?.message ?? String(error),
    stack: error?.stack ?? null,
    name: error?.name ?? null,
  });

  function handleFatal(kind, error, context = {}) {
    logger.error(`Fatal ${kind}: shutting down gracefully`, {
      event: "process_fatal_error",
      kind,
      ...context,
      error: describe(error),
    });
    shutdown(kind, { exitCode: 1 });
  }

  const onUnhandledRejection = (reason, promise) => {
    handleFatal("unhandledRejection", reason, {
      promiseState: promise ? "rejected" : "unknown",
    });
  };

  const onUncaughtException = (error, origin) => {
    handleFatal("uncaughtException", error, { origin: origin ?? "uncaughtException" });
  };

  return {
    register() {
      processRef.on("unhandledRejection", onUnhandledRejection);
      processRef.on("uncaughtException", onUncaughtException);
    },
    unregister() {
      processRef.removeListener("unhandledRejection", onUnhandledRejection);
      processRef.removeListener("uncaughtException", onUncaughtException);
    },
    onUnhandledRejection,
    onUncaughtException,
  };
}
