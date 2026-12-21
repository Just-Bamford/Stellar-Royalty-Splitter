/**
 * API versioning constants (#1598).
 *
 * `/api/v1` is the only versioned API surface with real REST routes today;
 * it is canonical (see src/openapi/build-spec.js). Legacy, unversioned
 * `/api/*` requests are redirected to it with Deprecation/Sunset headers
 * (see src/index.js).
 *
 * When a breaking change ships, add the new version to SUPPORTED_VERSIONS,
 * move the old one's entry into DEPRECATED_VERSIONS with its sunset date,
 * and update CURRENT_VERSION.
 */

export const CURRENT_VERSION = "v1";

export const SUPPORTED_VERSIONS = ["v1"];

/**
 * @type {Record<string, { deprecatedAt: string, sunsetAt: string, message: string }>}
 */
export const DEPRECATED_VERSIONS = {};
