/**
 * Accessible tooltip that stays on screen and works on touch devices (#1627).
 *
 * - Shows on hover and keyboard focus; hides on leave, blur or Escape.
 * - Touch: a long press (500 ms) shows it, a tap outside hides it. A normal tap
 *   still activates the trigger, so buttons keep working.
 * - Positioned with `computeTooltipPosition`: flips to the other side when
 *   there is no room and is clamped inside the viewport, never covering its
 *   trigger. Repositions on scroll and resize.
 * - The bubble ignores pointer events so it never blocks the UI under it, and
 *   uses high-contrast text at a readable size.
 */
import { ReactElement, cloneElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Placement, computeTooltipPosition } from "../lib/tooltip-position";
import "./Tooltip.css";

export const LONG_PRESS_MS = 500;

export interface TooltipProps {
  content: string;
  placement?: Placement;
  /** A single focusable element (button, link, input). */
  children: ReactElement;
}

export function Tooltip({ content, placement = "top", children }: TooltipProps) {
  const id = useId();
  const triggerRef = useRef<HTMLElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; placement: Placement }>({ top: -9999, left: -9999, placement });

  const show = useCallback(() => setOpen(true), []);
  const hide = useCallback(() => setOpen(false), []);

  const reposition = useCallback(() => {
    const trigger = triggerRef.current;
    const tip = tipRef.current;
    if (!trigger || !tip) return;
    const r = trigger.getBoundingClientRect();
    const next = computeTooltipPosition(
      { top: r.top, left: r.left, width: r.width, height: r.height },
      { width: tip.offsetWidth, height: tip.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      placement,
    );
    setPos({ top: next.top, left: next.left, placement: next.placement });
  }, [placement]);

  useLayoutEffect(() => {
    if (open) reposition();
  }, [open, content, reposition]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();
    const onOutside = (e: Event) => {
      if (!triggerRef.current?.contains(e.target as Node)) hide();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    document.addEventListener("touchstart", onOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
      document.removeEventListener("touchstart", onOutside);
    };
  }, [open, hide, reposition]);

  useEffect(() => () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
  }, []);

  const cancelPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };

  const props = children.props as Record<string, ((e: unknown) => void) | undefined>;
  const chain = (name: string, fn: () => void) => (e: unknown) => {
    props[name]?.(e);
    fn();
  };

  const trigger = cloneElement(children, {
    ref: (node: HTMLElement | null) => {
      triggerRef.current = node;
    },
    "aria-describedby": open ? id : undefined,
    onMouseEnter: chain("onMouseEnter", show),
    onMouseLeave: chain("onMouseLeave", hide),
    onFocus: chain("onFocus", show),
    onBlur: chain("onBlur", hide),
    onTouchStart: chain("onTouchStart", () => {
      cancelPress();
      pressTimer.current = setTimeout(show, LONG_PRESS_MS);
    }),
    onTouchEnd: chain("onTouchEnd", cancelPress),
    onTouchMove: chain("onTouchMove", cancelPress),
  } as Record<string, unknown>);

  return (
    <>
      {trigger}
      {open && (
        <div
          ref={tipRef}
          id={id}
          role="tooltip"
          className="app-tooltip"
          data-placement={pos.placement}
          style={{ top: `${pos.top}px`, left: `${pos.left}px` }}
        >
          {content}
        </div>
      )}
    </>
  );
}
