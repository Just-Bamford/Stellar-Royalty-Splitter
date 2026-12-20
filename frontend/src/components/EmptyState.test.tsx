import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { EmptyState, buildSuggestion } from "./EmptyState";

describe("EmptyState (#1605)", () => {
  it("names the query in the heading and suggests next steps", () => {
    render(<EmptyState query="xyz" entityLabel="collaborators" activeFilterCount={1} />);
    expect(screen.getByRole("heading", { name: 'No results found for "xyz"' })).toBeTruthy();
    expect(screen.getByText("No collaborators match your current search and filters.")).toBeTruthy();
    expect(screen.getByText(/Try a different search, check the spelling, or clear filters/)).toBeTruthy();
  });

  it("falls back to a generic heading when only filters are applied", () => {
    render(<EmptyState entityLabel="documents" activeFilterCount={2} />);
    expect(screen.getByRole("heading", { name: "No results found" })).toBeTruthy();
    expect(screen.getByText("No documents match your current filters.")).toBeTruthy();
    expect(screen.getByText(/clear filters to see all results/)).toBeTruthy();
  });

  it("trims whitespace-only queries instead of quoting them", () => {
    render(<EmptyState query="   " />);
    expect(screen.getByRole("heading", { name: "No results found" })).toBeTruthy();
  });

  it("shows clear-search and clear-filters actions that call back", () => {
    const onClearSearch = vi.fn();
    const onClearFilters = vi.fn();
    render(<EmptyState query="abc" onClearSearch={onClearSearch} onClearFilters={onClearFilters} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onClearSearch).toHaveBeenCalledTimes(1);
    expect(onClearFilters).toHaveBeenCalledTimes(1);
  });

  it("hides the clear-search button when there is no query", () => {
    render(<EmptyState onClearSearch={() => {}} onClearFilters={() => {}} clearFiltersLabel="Clear all filters" />);
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    expect(screen.getByRole("button", { name: "Clear all filters" })).toBeTruthy();
  });

  it("is distinguishable from a loading state", () => {
    render(<EmptyState query="abc" />);
    const el = screen.getByTestId("empty-state");
    expect(el.getAttribute("data-state")).toBe("empty");
    expect(el.getAttribute("aria-live")).toBe("polite");
    expect(el.getAttribute("aria-busy")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("renders the 'empty' variant without search suggestions", () => {
    render(<EmptyState variant="empty" entityLabel="transactions" description="Nothing has happened yet." />);
    expect(screen.getByRole("heading", { name: "No transactions yet" })).toBeTruthy();
    expect(screen.getByText("Nothing has happened yet.")).toBeTruthy();
    expect(screen.queryByText(/Try a different search/)).toBeNull();
    expect(screen.getByTestId("empty-state").getAttribute("data-variant")).toBe("empty");
  });

  it("buildSuggestion covers each combination", () => {
    expect(buildSuggestion({ hasQuery: true, hasFilters: false })).toMatch(/different search term/);
    expect(buildSuggestion({ hasQuery: false, hasFilters: true })).toMatch(/removing a filter/);
    expect(buildSuggestion({ hasQuery: false, hasFilters: false })).toMatch(/clear filters/);
  });
});
