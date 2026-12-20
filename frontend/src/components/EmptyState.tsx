import React from "react";
import "./EmptyState.css";

/**
 * Reusable empty / no-results state (#1605).
 *
 * - `variant="no-results"`: a search or filter matched nothing. Shows
 *   `No results found for "<query>"`, what to try next, and obvious
 *   "Clear search" / "Clear filters" actions.
 * - `variant="empty"`: there is genuinely no data yet (nothing to filter).
 *
 * It is deliberately distinct from loading UI: a static "search complete"
 * icon (never a spinner or skeleton), no `role="status"`/`aria-busy` (those
 * belong to loading indicators), `aria-live="polite"` so the outcome is
 * announced, and `data-state="empty"`. Callers must render it only once their
 * data has finished loading.
 */
export interface EmptyStateProps {
  variant?: "no-results" | "empty";
  /** The active search text, quoted in the heading when present. */
  query?: string;
  /** Plural noun for what is being searched, e.g. "collaborators". */
  entityLabel?: string;
  /** Number of non-search filters currently applied. */
  activeFilterCount?: number;
  onClearSearch?: () => void;
  onClearFilters?: () => void;
  clearFiltersLabel?: string;
  /** Override the heading. */
  title?: string;
  /** Override the explanatory line under the heading. */
  description?: React.ReactNode;
  /** Override the "what to try next" hint. */
  suggestion?: React.ReactNode;
  /** Extra action(s), e.g. a "Create" button for the empty variant. */
  action?: React.ReactNode;
  testId?: string;
  compact?: boolean;
  className?: string;
}

function NoResultsIcon() {
  return (
    <svg viewBox="0 0 48 48" width="40" height="40" aria-hidden="true" focusable="false">
      <circle cx="21" cy="21" r="12" fill="none" stroke="currentColor" strokeWidth="3" />
      <line x1="30" y1="30" x2="41" y2="41" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      <line x1="16" y1="16" x2="26" y2="26" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      <line x1="26" y1="16" x2="16" y2="26" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function EmptyIcon() {
  return (
    <svg viewBox="0 0 48 48" width="40" height="40" aria-hidden="true" focusable="false">
      <rect x="8" y="12" width="32" height="26" rx="4" fill="none" stroke="currentColor" strokeWidth="3" />
      <path d="M8 22h10l3 4h6l3-4h10" fill="none" stroke="currentColor" strokeWidth="3" strokeLinejoin="round" />
    </svg>
  );
}

export function buildSuggestion({
  hasQuery,
  hasFilters,
}: {
  hasQuery: boolean;
  hasFilters: boolean;
}): string {
  if (hasQuery && hasFilters) return "Try a different search, check the spelling, or clear filters to see more results.";
  if (hasQuery) return "Try a different search term or check the spelling.";
  if (hasFilters) return "Try removing a filter or clear filters to see all results.";
  return "Try a different search or clear filters.";
}

export function EmptyState({
  variant = "no-results",
  query,
  entityLabel = "items",
  activeFilterCount = 0,
  onClearSearch,
  onClearFilters,
  clearFiltersLabel = "Clear filters",
  title,
  description,
  suggestion,
  action,
  testId = "empty-state",
  compact = false,
  className = "",
}: EmptyStateProps) {
  const trimmed = query?.trim() ?? "";
  const hasQuery = trimmed.length > 0;
  const hasFilters = activeFilterCount > 0;
  const isNoResults = variant === "no-results";

  const heading =
    title ??
    (isNoResults
      ? hasQuery
        ? `No results found for "${trimmed}"`
        : "No results found"
      : `No ${entityLabel} yet`);

  const detail =
    description ??
    (isNoResults ? `No ${entityLabel} match your current ${hasQuery && hasFilters ? "search and filters" : hasQuery ? "search" : "filters"}.` : null);

  const hint = suggestion ?? (isNoResults ? buildSuggestion({ hasQuery, hasFilters }) : null);

  return (
    <div
      className={`empty-state-block${compact ? " empty-state-block--compact" : ""} ${className}`.trim()}
      aria-live="polite"
      data-testid={testId}
      data-state="empty"
      data-variant={variant}
    >
      <span className="empty-state-block__icon">{isNoResults ? <NoResultsIcon /> : <EmptyIcon />}</span>
      <h3 className="empty-state-block__title">{heading}</h3>
      {detail && <p className="empty-state-block__detail">{detail}</p>}
      {hint && <p className="empty-state-block__hint">{hint}</p>}
      {(onClearSearch && hasQuery) || onClearFilters || action ? (
        <div className="empty-state-block__actions">
          {onClearSearch && hasQuery && (
            <button type="button" className="empty-state-block__btn" onClick={onClearSearch}>
              Clear search
            </button>
          )}
          {onClearFilters && (
            <button
              type="button"
              className="empty-state-block__btn empty-state-block__btn--primary"
              onClick={onClearFilters}
            >
              {clearFiltersLabel}
            </button>
          )}
          {action}
        </div>
      ) : null}
    </div>
  );
}

export default EmptyState;
