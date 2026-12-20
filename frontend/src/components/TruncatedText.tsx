import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { middleEllipsis } from "../utils/truncate";
import "./TruncatedText.css";

/**
 * Text that may not fit, with a visible ellipsis and a way to read it in full
 * (#1611).
 *
 * - `mode="end"` (default): CSS `text-overflow: ellipsis` inside the available
 *   width. Overflow is measured, and only text that is actually cut off gets
 *   the tooltip and becomes focusable.
 * - `mode="middle"`: for addresses, contract IDs and hashes. Shows
 *   `GABCDE…WXYZ`; the full value is always available in the tooltip and to
 *   screen readers. Truncates further on small screens (`compactHead` /
 *   `compactTail` below `compactBreakpoint`).
 *
 * The tooltip opens on hover, on keyboard focus, and on tap (touch), and
 * closes on Escape, blur, or mouse leave.
 */
export interface TruncatedTextProps {
  text: string | null | undefined;
  mode?: "end" | "middle";
  head?: number;
  tail?: number;
  compactHead?: number;
  compactTail?: number;
  /** Viewport width (px) at or below which compact sizes apply. */
  compactBreakpoint?: number;
  /** Max width for `mode="end"` (any CSS length). Defaults to the container. */
  maxWidth?: string;
  /** Accessible description prefix, e.g. "Wallet address". */
  label?: string;
  /** Render as `<code>` (monospace) instead of `<span>`. */
  code?: boolean;
  /**
   * Set to false when rendered inside a link, button or other control: the
   * full value is then exposed via the native `title` tooltip and to screen
   * readers, without adding a nested focusable element.
   */
  interactive?: boolean;
  className?: string;
  fallback?: React.ReactNode;
  "data-testid"?: string;
}

function useMediaQuery(query: string): boolean {
  const get = () => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query).matches : false);
  const [matches, setMatches] = useState(get);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener?.("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }, [query]);
  return matches;
}

export function TruncatedText({
  text,
  mode = "end",
  head = 6,
  tail = 4,
  compactHead,
  compactTail,
  compactBreakpoint = 480,
  maxWidth,
  label,
  code = false,
  interactive = true,
  className = "",
  fallback = "—",
  "data-testid": testId,
}: TruncatedTextProps) {
  const value = text ?? "";
  const tooltipId = useId();
  const textRef = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const compact = useMediaQuery(`(max-width: ${compactBreakpoint}px)`);

  const h = compact ? compactHead ?? Math.min(head, 4) : head;
  const t = compact ? compactTail ?? Math.min(tail, 4) : tail;
  const shown = mode === "middle" ? middleEllipsis(value, h, t) : value;

  const measure = useCallback(() => {
    const el = textRef.current;
    if (!el || mode !== "end") return;
    setOverflowing(el.scrollWidth > el.clientWidth + 1);
  }, [mode]);

  useLayoutEffect(() => {
    measure();
  }, [measure, value, maxWidth]);

  useEffect(() => {
    if (mode !== "end" || typeof ResizeObserver === "undefined" || !textRef.current) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(textRef.current);
    return () => ro.disconnect();
  }, [measure, mode]);

  if (!value) return <span className={`truncated-text truncated-text--empty ${className}`.trim()}>{fallback}</span>;

  const truncated = mode === "middle" ? shown !== value : overflowing;
  const Tag = (code ? "code" : "span") as "span";

  const textNode = (
    <Tag
      ref={textRef as React.Ref<HTMLSpanElement>}
      className={`truncated-text__value${mode === "end" ? " truncated-text__value--end" : ""}`}
      style={mode === "end" && maxWidth ? { maxWidth } : undefined}
      aria-hidden={mode === "middle" && truncated ? true : undefined}
    >
      {shown}
    </Tag>
  );

  if (!truncated) {
    return (
      <span className={`truncated-text ${className}`.trim()} data-testid={testId} data-truncated="false">
        {textNode}
      </span>
    );
  }

  const srText =
    mode === "middle" ? <span className="truncated-text__sr">{label ? `${label}: ${value}` : value}</span> : null;

  if (!interactive) {
    return (
      <span
        className={`truncated-text ${className}`.trim()}
        data-testid={testId}
        data-truncated="true"
        title={label ? `${label}: ${value}` : value}
      >
        {textNode}
        {srText}
      </span>
    );
  }

  return (
    <span
      className={`truncated-text truncated-text--interactive ${className}`.trim()}
      data-testid={testId}
      data-truncated="true"
      tabIndex={0}
      // middle mode already carries the full value as screen-reader text
      aria-describedby={mode === "end" ? tooltipId : undefined}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onClick={() => setOpen((v) => !v)}
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
    >
      {textNode}
      {srText}
      <span
        id={tooltipId}
        role="tooltip"
        aria-hidden={mode === "middle" ? true : undefined}
        className={`truncated-text__tooltip${open ? " truncated-text__tooltip--open" : ""}`}
      >
        {label ? `${label}: ` : ""}
        {value}
      </span>
    </span>
  );
}

export default TruncatedText;
