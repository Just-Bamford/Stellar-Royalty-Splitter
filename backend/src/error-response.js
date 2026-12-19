import logger from "./logger.js";

export const defaultErrorCodes = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  409: "conflict",
  413: "payload_too_large",
  415: "unsupported_media_type",
  429: "too_many_requests",
  500: "internal_server_error",
  503: "service_unavailable",
};

export const retryableErrorCodes = {
  too_many_requests: true,
  service_unavailable: true,
  request_timeout: true,
  internal_server_error: false,
};

export function normalizeErrorCode(status, code) {
  return code || defaultErrorCodes[status] || "error";
}

export function buildErrorPayload(status, code, message, extra = {}) {
  const normalizedCode = normalizeErrorCode(status, code);
  const retryable = retryableErrorCodes[normalizedCode] || false;
  const retryAfter = retryable ? (status === 429 ? 60 : 5) : null; // Default retry after hints
  const isServerError = status >= 500 && status !== 503;
  const safeCode = isServerError ? "server_error" : normalizedCode;
  const safeMessage = isServerError ? "Internal server error" : message;
  
  return {
    success: false,
    status,
    code: safeCode,
    message: safeMessage,
    error: safeMessage,
    retryable,
    retryAfter,
    ...extra,
  };
}

export function sendError(res, status, code, message, extra = {}) {
  return res.status(status).json(buildErrorPayload(status, code, message, extra));
}

export function errorResponse(code, message, status) {
  const inferredStatus = typeof status === "number"
    ? status
    : ["validation_failed", "invalid_input", "bad_request"].includes(code)
      ? 400
      : code === "not_found"
        ? 404
        : code === "forbidden"
          ? 403
          : code === "unauthorized"
            ? 401
            : 500;
  return buildErrorPayload(inferredStatus, code, message);
}

export function sendValidationError(res, issues) {
  const firstMessage = issues.length > 0 ? issues[0].message : "Validation failed";
  return sendError(res, 400, "validation_failed", firstMessage, { details: issues });
}

/**
 * Express 404 handler for any request that reaches the end of the router
 * stack without matching a route. Mount this after every route/router so
 * unmatched paths get the standard error shape instead of Express's default
 * HTML 404 page (#662).
 */
export function notFoundHandler(req, res) {
  return sendError(res, 404, "not_found", "Resource not found");
}

/**
 * Central Express error-handling middleware. Normalizes every thrown/next(err)
 * error into the standard { status, code, message, error } shape, logs the
 * full error server-side, and never leaks a stack trace or internal detail
 * to the client (#662). Mount this last, after notFoundHandler.
 */
export function errorHandler(err, _req, res, _next) {
  if (err.type === "entity.too.large") {
    return sendError(res, 413, "payload_too_large", "Payload too large");
  }
  logger.error("Unhandled request error", {
    errorName: err?.name,
    errorCode: err?.code,
  });

  if (err.status && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
    const publicCode = typeof err.code === "string" ? err.code : undefined;
    const publicMessage = err.status === 404
      ? "Resource not found"
      : err.status === 400
        ? "Invalid input"
        : err.status === 401
          ? "Authentication required"
          : err.status === 403
            ? "Access denied"
            : "Request failed";
    return sendError(res, err.status, publicCode, publicMessage);
  }

  if (err.status === 503) {
    return sendError(res, 503, "service_unavailable", "Service unavailable");
  }

  return sendError(res, 500, "server_error", "Internal server error");
}
