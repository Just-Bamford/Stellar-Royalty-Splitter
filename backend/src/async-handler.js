/**
 * Wraps an async Express route handler so a rejected promise is forwarded to
 * `next(err)` and reaches the central error middleware. Express 4 does not do
 * this on its own, so without the wrapper a rejection is never answered.
 */
export function asyncHandler(fn) {
  return function wrappedAsyncHandler(req, res, next) {
    Promise.resolve()
      .then(() => fn(req, res, next))
      .catch(next);
  };
}
