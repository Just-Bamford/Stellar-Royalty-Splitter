/**
 * Application-wide constants.
 * All enum values used in validation and business logic are defined here so
 * every module imports from one authoritative source.
 */

/**
 * Allowed royalty type values for contracts.
 * - fixed:   a flat percentage applied to every sale
 * - tiered:  percentage varies by sales volume band
 * - dynamic: percentage is computed at runtime from an oracle or formula
 */
export const ROYALTY_TYPES = ["fixed", "tiered", "dynamic"];
