/**
 * Truncation helpers (#1611).
 *
 * Addresses, contract IDs and hashes are truncated in the MIDDLE so both the
 * recognisable prefix (G…/C…) and the checksum-like suffix stay visible.
 */

export const ELLIPSIS = "…";

/**
 * Shorten `value` to `head` leading + `tail` trailing characters joined by an
 * ellipsis. Returns the value unchanged when shortening would not save space.
 */
export function middleEllipsis(value: string | null | undefined, head = 6, tail = 4): string {
  if (!value) return "";
  const h = Math.max(0, Math.floor(head));
  const t = Math.max(0, Math.floor(tail));
  if (value.length <= h + t + 1) return value;
  return `${value.slice(0, h)}${ELLIPSIS}${t > 0 ? value.slice(-t) : ""}`;
}

/** True when middleEllipsis would actually hide characters. */
export function isMiddleTruncated(value: string | null | undefined, head = 6, tail = 4): boolean {
  return Boolean(value) && middleEllipsis(value, head, tail) !== value;
}

/** Default (desktop) and compact (small screen) sizes for common value kinds. */
export const TRUNCATE_PRESETS = {
  address: { head: 8, tail: 6, compactHead: 4, compactTail: 4 },
  hash: { head: 8, tail: 6, compactHead: 6, compactTail: 4 },
  short: { head: 6, tail: 4, compactHead: 4, compactTail: 4 },
} as const;
