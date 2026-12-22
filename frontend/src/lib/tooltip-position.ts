/**
 * Tooltip positioning that keeps the tooltip on screen (#1627).
 *
 * Coordinates are viewport coordinates (as from getBoundingClientRect), for
 * `position: fixed` elements, so scrolling never shifts the result.
 *
 * 1. Try the preferred side, placing the tooltip next to the target with a gap
 *    so it never covers the target itself.
 * 2. If it doesn't fit on that side, flip to the opposite side, then try the
 *    two remaining sides; the first side with room wins.
 * 3. Clamp the result inside the viewport (minus a margin) so no edge is cut
 *    off, even when no side fully fits (e.g. a very small screen).
 */

export type Placement = "top" | "bottom" | "left" | "right";

export interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface TooltipPosition {
  top: number;
  left: number;
  placement: Placement;
  /** True when no side had room and the tooltip was only clamped. */
  clamped: boolean;
}

const OPPOSITE: Record<Placement, Placement> = { top: "bottom", bottom: "top", left: "right", right: "left" };

function order(preferred: Placement): Placement[] {
  const rest = (["top", "bottom", "left", "right"] as Placement[]).filter((p) => p !== preferred && p !== OPPOSITE[preferred]);
  return [preferred, OPPOSITE[preferred], ...rest];
}

function place(target: Rect, tip: Size, placement: Placement, gap: number): { top: number; left: number } {
  const centerX = target.left + target.width / 2 - tip.width / 2;
  const centerY = target.top + target.height / 2 - tip.height / 2;
  switch (placement) {
    case "top":
      return { top: target.top - gap - tip.height, left: centerX };
    case "bottom":
      return { top: target.top + target.height + gap, left: centerX };
    case "left":
      return { top: centerY, left: target.left - gap - tip.width };
    case "right":
      return { top: centerY, left: target.left + target.width + gap };
  }
}

function fitsOnSide(target: Rect, tip: Size, placement: Placement, viewport: Size, gap: number, margin: number): boolean {
  switch (placement) {
    case "top":
      return target.top - gap - tip.height >= margin;
    case "bottom":
      return target.top + target.height + gap + tip.height <= viewport.height - margin;
    case "left":
      return target.left - gap - tip.width >= margin;
    case "right":
      return target.left + target.width + gap + tip.width <= viewport.width - margin;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

export function computeTooltipPosition(
  target: Rect,
  tip: Size,
  viewport: Size,
  preferred: Placement = "bottom",
  { gap = 10, margin = 8 }: { gap?: number; margin?: number } = {},
): TooltipPosition {
  const placement = order(preferred).find((p) => fitsOnSide(target, tip, p, viewport, gap, margin));
  const chosen = placement ?? preferred;
  const raw = place(target, tip, chosen, gap);
  return {
    top: clamp(raw.top, margin, viewport.height - margin - tip.height),
    left: clamp(raw.left, margin, viewport.width - margin - tip.width),
    placement: chosen,
    clamped: placement === undefined,
  };
}
