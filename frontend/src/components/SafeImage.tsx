/**
 * An <img> that never leaves a broken-image icon behind (#1631).
 *
 * When the image fails to load it:
 *   - shows a placeholder instead: the `fallback` node if given (for example
 *     initials), otherwise a gray box with the alt text visible in it;
 *   - logs the failure (console and the app's error log / monitoring hook);
 *   - for `critical` images (profile pictures and the like) also shows an
 *     error message announced to screen readers;
 *   - offers a retry button that reloads the image, bypassing the cache.
 */

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { logErrorSafely } from "../lib/error-logger";
import "./SafeImage.css";

export interface SafeImageProps {
  src: string | null | undefined;
  /** Required: describes the image, and is shown in its place if it fails. */
  alt: string;
  className?: string;
  style?: CSSProperties;
  /** Rendered instead of the default placeholder when the image is missing or fails. */
  fallback?: ReactNode;
  /** Show an error message when this image fails (profile pictures, logos...). */
  critical?: boolean;
  /** Offer a retry button after a failure. Defaults to true. */
  retryable?: boolean;
}

/** Adds a cache-busting parameter so a retry really refetches the image. */
export function withRetryParam(src: string, attempt: number): string {
  if (attempt === 0 || src.startsWith("data:") || src.startsWith("blob:")) return src;
  const [base, hash = ""] = src.split("#");
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}retry=${attempt}${hash ? `#${hash}` : ""}`;
}

export function SafeImage({
  src,
  alt,
  className,
  style,
  fallback,
  critical = false,
  retryable = true,
}: SafeImageProps) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // A new image starts fresh.
  useEffect(() => {
    setFailed(false);
    setAttempt(0);
  }, [src]);

  const handleError = () => {
    setFailed(true);
    logErrorSafely(new Error(`Image failed to load: ${alt || "(no alt text)"}`), {
      level: "feature",
      source: "image",
      src,
      critical,
      attempt,
    });
  };

  const placeholder =
    fallback ?? (
      <span
        className={`safe-image-placeholder ${className ?? ""}`.trim()}
        style={style}
        role="img"
        aria-label={alt}
        data-testid="safe-image-placeholder"
      >
        <span className="safe-image-placeholder__alt">{alt}</span>
      </span>
    );

  if (!src) return <>{placeholder}</>;
  if (!failed) {
    return (
      <img
        src={withRetryParam(src, attempt)}
        alt={alt}
        className={className}
        style={style}
        onError={handleError}
      />
    );
  }

  return (
    <span className="safe-image-failed" data-testid="safe-image-failed">
      {placeholder}
      {critical && (
        <span className="safe-image-error" role="alert">
          Couldn&apos;t load {alt || "image"}.
        </span>
      )}
      {retryable && (
        <button
          type="button"
          className="safe-image-retry"
          aria-label={`Retry loading ${alt || "image"}`}
          onClick={() => {
            setAttempt((n) => n + 1);
            setFailed(false);
          }}
        >
          Retry
        </button>
      )}
    </span>
  );
}

export default SafeImage;
