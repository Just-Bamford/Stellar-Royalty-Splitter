/**
 * Search suggestions / autocomplete (#1610): fast local suggestions, loading
 * and timeout states for a slow API, offline fallback to cached suggestions,
 * keyboard navigation, and searching without suggestions.
 */
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { Search, type Searcher } from "./Search";
import { DEBOUNCE_MS, LOADING_DELAY_MS, TIMEOUT_MS, type SuggestionFetcher } from "../hooks/useSearchSuggestions";
import {
  addRecentSearch,
  cacheSuggestions,
  getCachedSuggestions,
  getRecentSearches,
  localSuggestions,
  mergeSuggestions,
  RECENT_LIMIT,
  SUGGESTION_TTL_MS,
} from "../lib/search-cache";

vi.mock("../lib/analytics", () => ({ analytics: { dispatch: vi.fn() } }));

const emptyResults = { collaborators: [], transactions: [], disputes: [], totalResults: 0 };

function setOnline(value: boolean) {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => value });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderSearch(fetcher: SuggestionFetcher, searcher: Searcher = vi.fn().mockResolvedValue(emptyResults)) {
  render(<Search suggestionFetcher={fetcher} searcher={searcher} />);
  const input = screen.getByRole("combobox");
  return { input, searcher };
}

function type(input: HTMLElement, value: string) {
  act(() => {
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value } });
  });
}

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
}

const options = () => screen.queryAllByRole("option").map((option) => option.textContent);

beforeEach(() => {
  localStorage.clear();
  setOnline(true);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  setOnline(true);
});

describe("Search suggestions", () => {
  it("shows recent and cached suggestions instantly, before the API answers", () => {
    addRecentSearch("royalty split");
    cacheSuggestions("ro", ["royalties Q1", "rock band"]);
    const fetcher = vi.fn<SuggestionFetcher>(() => new Promise(() => {}));
    const { input } = renderSearch(fetcher);

    type(input, "ro");

    // No timers advanced: these are on screen on the same frame as the keystroke.
    expect(options()).toEqual(["royalty split", "royalties Q1", "rock band"]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fetches API suggestions once typing pauses and shows them within 300ms", async () => {
    const fetcher = vi.fn<SuggestionFetcher>().mockResolvedValue(["stellar", "stellar royalties"]);
    const { input } = renderSearch(fetcher);

    type(input, "s");
    type(input, "st");
    type(input, "ste");
    expect(fetcher).not.toHaveBeenCalled(); // debounced, not one call per keystroke

    await advance(DEBOUNCE_MS);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe("ste");
    expect(DEBOUNCE_MS).toBeLessThan(300);
    expect(options()).toEqual(["stellar", "stellar royalties"]);
  });

  it("shows a loading state when the API is slower than 500ms", async () => {
    const slow = deferred<string[]>();
    const { input } = renderSearch(() => slow.promise);

    type(input, "dis");
    await advance(LOADING_DELAY_MS - 1);
    expect(screen.queryByText("Loading suggestions…")).not.toBeInTheDocument();

    await advance(1);
    expect(screen.getByText("Loading suggestions…")).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-busy", "true");

    await act(async () => slow.resolve(["dispute 42"]));
    expect(screen.queryByText("Loading suggestions…")).not.toBeInTheDocument();
    expect(options()).toEqual(["dispute 42"]);
  });

  it("times out gracefully and still lets the user search manually", async () => {
    // A fetcher that never settles, even when aborted.
    const { input, searcher } = renderSearch(() => new Promise(() => {}));

    type(input, "payout");
    await advance(DEBOUNCE_MS + TIMEOUT_MS);

    expect(screen.getByText(/taking too long\. Press Enter to search anyway/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(searcher).toHaveBeenCalledWith("payout", expect.any(AbortSignal));
  });

  it("falls back to cached suggestions when the API errors", async () => {
    cacheSuggestions("tok", ["token XLM", "token USDC"]);
    const { input } = renderSearch(vi.fn<SuggestionFetcher>().mockRejectedValue(new Error("503")));

    type(input, "tok");
    await advance(DEBOUNCE_MS);

    expect(screen.getByText(/unavailable right now/)).toBeInTheDocument();
    expect(options()).toEqual(["token XLM", "token USDC"]);
  });

  it("works offline from cached suggestions without calling the API", async () => {
    cacheSuggestions("col", ["collaborator alice"]);
    setOnline(false);
    const fetcher = vi.fn<SuggestionFetcher>();
    const { input } = renderSearch(fetcher);

    type(input, "col");
    await advance(DEBOUNCE_MS + TIMEOUT_MS);

    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.getByText("Offline: showing saved suggestions.")).toBeInTheDocument();
    expect(options()).toEqual(["collaborator alice"]);
  });

  it("caches API suggestions for later offline use", async () => {
    const { input } = renderSearch(vi.fn<SuggestionFetcher>().mockResolvedValue(["alpha", "alphabet"]));
    type(input, "alp");
    await advance(DEBOUNCE_MS);
    expect(getCachedSuggestions("alp")).toEqual(["alpha", "alphabet"]);
    expect(getCachedSuggestions("alph")).toEqual(["alpha", "alphabet"]);
  });
});

describe("Keyboard navigation", () => {
  async function withSuggestions() {
    const view = renderSearch(vi.fn<SuggestionFetcher>().mockResolvedValue(["one", "two", "three"]));
    type(view.input, "on");
    await advance(DEBOUNCE_MS);
    return view;
  }

  it("arrow keys move the highlight and wrap around", async () => {
    const { input } = await withSuggestions();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: "one" })).toHaveAttribute("aria-selected", "true");
    expect(input.getAttribute("aria-activedescendant")).toBe(screen.getByRole("option", { name: "one" }).id);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: "three" })).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { name: "one" })).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getByRole("option", { name: "three" })).toHaveAttribute("aria-selected", "true");
  });

  it("Enter selects the highlighted suggestion and searches for it", async () => {
    const { input, searcher } = await withSuggestions();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });

    expect(input).toHaveValue("two");
    expect(searcher).toHaveBeenCalledWith("two", expect.any(AbortSignal));
    expect(getRecentSearches()[0]).toBe("two");
    expect(screen.getByRole("listbox", { hidden: true })).not.toBeVisible();
  });

  it("Enter without a highlight searches the typed text", async () => {
    const { input, searcher } = await withSuggestions();
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(searcher).toHaveBeenCalledWith("on", expect.any(AbortSignal));
  });

  it("Escape closes the suggestion list", async () => {
    const { input } = await withSuggestions();
    expect(input).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveAttribute("aria-expanded", "false");
  });
});

describe("Searching", () => {
  it("renders grouped results", async () => {
    const searcher = vi.fn<Searcher>().mockResolvedValue({
      collaborators: [{ walletAddress: "GABC", name: "Alice" }],
      transactions: [{ txHash: "deadbeef", type: "distribute" }],
      disputes: [],
      totalResults: 2,
    });
    const { input } = renderSearch(vi.fn<SuggestionFetcher>().mockResolvedValue([]), searcher);

    type(input, "alice");
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });

    expect(screen.getByText("2 results for “alice”.")).toBeInTheDocument();
    expect(screen.getByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("distribute · deadbeef")).toBeInTheDocument();
  });

  it("shows an error with a retry when the search request fails", async () => {
    const searcher = vi.fn<Searcher>().mockRejectedValueOnce(new Error("Request failed (500)")).mockResolvedValue(emptyResults);
    const { input } = renderSearch(vi.fn<SuggestionFetcher>().mockResolvedValue([]), searcher);

    type(input, "bob");
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Search failed: Request failed (500)");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    });
    expect(searcher).toHaveBeenCalledTimes(2);
    expect(screen.getByText("No results for “bob”.")).toBeInTheDocument();
  });

  it("offline submissions are saved to recent searches instead of failing silently", async () => {
    setOnline(false);
    const searcher = vi.fn<Searcher>();
    const { input } = renderSearch(vi.fn<SuggestionFetcher>(), searcher);

    type(input, "carol");
    await act(async () => {
      fireEvent.submit(input.closest("form")!);
    });
    expect(searcher).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(/offline/i);
    expect(getRecentSearches()).toContain("carol");
  });
});

describe("search-cache", () => {
  it("keeps the most recent unique searches, newest first", () => {
    for (let i = 0; i < RECENT_LIMIT + 2; i += 1) addRecentSearch(`q${i}`);
    addRecentSearch("Q5");
    const recent = getRecentSearches();
    expect(recent).toHaveLength(RECENT_LIMIT);
    expect(recent[0]).toBe("Q5");
    expect(recent.filter((item) => item.toLowerCase() === "q5")).toHaveLength(1);
  });

  it("expires cached suggestions after the TTL", () => {
    cacheSuggestions("ab", ["abc"], 0);
    expect(getCachedSuggestions("ab", SUGGESTION_TTL_MS)).toEqual(["abc"]);
    expect(getCachedSuggestions("ab", SUGGESTION_TTL_MS + 1)).toBeNull();
  });

  it("survives corrupt storage", () => {
    localStorage.setItem("srs_search_recent", "{not json");
    localStorage.setItem("srs_search_suggestions", "[]");
    expect(getRecentSearches()).toEqual([]);
    expect(localSuggestions("x")).toEqual([]);
  });

  it("merges without case-insensitive duplicates", () => {
    expect(mergeSuggestions(["Alpha", "beta"], ["alpha", "Gamma"], 3)).toEqual(["Alpha", "beta", "Gamma"]);
  });
});
