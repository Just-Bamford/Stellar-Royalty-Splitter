import { describe, expect, it } from "vitest";
import { computeTooltipPosition } from "./tooltip-position";

const viewport = { width: 375, height: 667 }; // small phone
const tip = { width: 200, height: 60 };

describe("computeTooltipPosition (#1627)", () => {
  it("uses the preferred side when there is room, without covering the target", () => {
    const target = { top: 300, left: 100, width: 80, height: 40 };
    const pos = computeTooltipPosition(target, tip, viewport, "bottom");
    expect(pos.placement).toBe("bottom");
    expect(pos.top).toBe(300 + 40 + 10);
    expect(pos.clamped).toBe(false);
  });

  it("flips to the opposite side near the bottom edge", () => {
    const target = { top: 620, left: 100, width: 80, height: 40 };
    const pos = computeTooltipPosition(target, tip, viewport, "bottom");
    expect(pos.placement).toBe("top");
    expect(pos.top + tip.height).toBeLessThanOrEqual(target.top);
  });

  it("flips to the opposite side near the top edge", () => {
    const target = { top: 4, left: 100, width: 80, height: 30 };
    expect(computeTooltipPosition(target, tip, viewport, "top").placement).toBe("bottom");
  });

  it("clamps horizontally so no edge is cut off near the right side", () => {
    const target = { top: 300, left: 340, width: 30, height: 30 };
    const pos = computeTooltipPosition(target, tip, viewport, "bottom");
    expect(pos.left + tip.width).toBeLessThanOrEqual(viewport.width - 8);
    expect(pos.left).toBeGreaterThanOrEqual(8);
  });

  it("falls back to another axis when left/right have no room", () => {
    const target = { top: 300, left: 150, width: 80, height: 30 };
    const pos = computeTooltipPosition(target, tip, viewport, "right");
    expect(["top", "bottom"]).toContain(pos.placement);
  });

  it("stays inside the viewport even when nothing fits", () => {
    const pos = computeTooltipPosition(
      { top: 0, left: 0, width: 100, height: 100 },
      { width: 300, height: 300 },
      { width: 320, height: 320 },
    );
    expect(pos.clamped).toBe(true);
    expect(pos.top).toBeGreaterThanOrEqual(8);
    expect(pos.left).toBeGreaterThanOrEqual(8);
  });
});
