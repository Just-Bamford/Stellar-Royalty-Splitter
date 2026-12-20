/**
 * Error-code constants shared by error-response.js and the OpenAPI builder
 * (#1604). Kept free of imports so documentation tooling can load it without
 * initialising the logger or database.
 */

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
