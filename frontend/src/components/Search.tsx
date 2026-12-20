import React, { useCallback, useId, useRef, useState } from "react";
import { api, type UniversalSearchResults } from "../api";
import { analytics } from "../lib/analytics";
import { addRecentSearch } from "../lib/search-cache";
import {
  MIN_QUERY_LENGTH,
  useSearchSuggestions,
  type SuggestionFetcher,
} from "../hooks/useSearchSuggestions";
import "./Search.css";

/**
 * Universal search with autocomplete (#1610).
 *
 * The suggestion list is a WAI-ARIA combobox: ArrowDown/ArrowUp move through
 * suggestions, Enter picks the highlighted one (or searches the typed text
 * when none is highlighted), Escape closes the list. Suggestions come from
 * useSearchSuggestions, which shows recent and cached entries instantly and
 * degrades gracefully when the API is slow, failing or offline. Searching
 * never depends on suggestions being available.
 */

export type Searcher = (query: string, signal: AbortSignal) => Promise<UniversalSearchResults>;

const defaultSearcher: Searcher = async (query, signal) => (await api.search(query, { signal })).data;

export interface SearchProps {
  /** Called with the submitted query; defaults to the universal search API. */
  searcher?: Searcher;
  /** Suggestion source; defaults to GET /search/suggestions. */
  suggestionFetcher?: SuggestionFetcher;
  placeholder?: string;
}

type ResultsState =
  | { kind: "idle" }
  | { kind: "loading"; query: string }
  | { kind: "error"; query: string; message: string }
  | { kind: "done"; query: string; data: UniversalSearchResults };

export function Search({ searcher = defaultSearcher, suggestionFetcher, placeholder }: SearchProps) {
  const id = useId();
  const listboxId = `${id}-listbox`;
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const [results, setResults] = useState<ResultsState>({ kind: "idle" });
  const searchAbort = useRef<AbortController | null>(null);

  const { suggestions, status, loading, error, online } = useSearchSuggestions(query, suggestionFetcher);
  const showList = open && suggestions.length > 0;

  const runSearch = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      setOpen(false);
      setHighlighted(-1);
      if (text.length < MIN_QUERY_LENGTH) {
        setResults({ kind: "error", query: text, message: `Type at least ${MIN_QUERY_LENGTH} characters to search.` });
        return;
      }
      addRecentSearch(text);
      analytics.dispatch("search_submitted", { length: text.length, online });

      if (!online) {
        setResults({
          kind: "error",
          query: text,
          message: "You're offline. Search needs a connection; your query was saved to recent searches.",
        });
        return;
      }

      searchAbort.current?.abort();
      const controller = new AbortController();
      searchAbort.current = controller;
      setResults({ kind: "loading", query: text });
      try {
        const data = await searcher(text, controller.signal);
        if (!controller.signal.aborted) setResults({ kind: "done", query: text, data });
      } catch (err) {
        if (controller.signal.aborted) return;
        setResults({
          kind: "error",
          query: text,
          message: err instanceof Error && err.message ? `Search failed: ${err.message}` : "Search failed. Try again.",
        });
      }
    },
    [online, searcher]
  );

  const choose = (value: string) => {
    setQuery(value);
    void runSearch(value);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setOpen(true);
        if (suggestions.length > 0) setHighlighted((index) => (index + 1) % suggestions.length);
        break;
      case "ArrowUp":
        event.preventDefault();
        setOpen(true);
        if (suggestions.length > 0) {
          setHighlighted((index) => (index <= 0 ? suggestions.length - 1 : index - 1));
        }
        break;
      case "Enter":
        event.preventDefault();
        if (showList && highlighted >= 0 && highlighted < suggestions.length) choose(suggestions[highlighted]);
        else void runSearch(query);
        break;
      case "Escape":
        if (showList) {
          event.preventDefault();
          setOpen(false);
          setHighlighted(-1);
        }
        break;
      default:
        break;
    }
  };

  let statusText = "";
  if (status === "offline") statusText = "Offline: showing saved suggestions.";
  else if (loading) statusText = "Loading suggestions…";
  else if (status === "error" && error) statusText = error;

  const activeId = showList && highlighted >= 0 ? `${id}-option-${highlighted}` : undefined;

  return (
    <div className="srs-search">
      <form
        role="search"
        className="srs-search__form"
        onSubmit={(event) => {
          event.preventDefault();
          void runSearch(query);
        }}
      >
        <label htmlFor={`${id}-input`} className="srs-search__label">
          Search collaborators, transactions and disputes
        </label>
        <div className="srs-search__field">
          <input
            id={`${id}-input`}
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={showList}
            aria-controls={listboxId}
            aria-activedescendant={activeId}
            aria-busy={loading || undefined}
            autoComplete="off"
            value={query}
            placeholder={placeholder ?? "Search…"}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(true);
              setHighlighted(-1);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 120)}
            onKeyDown={onKeyDown}
          />
          <button type="submit" className="srs-search__submit">
            Search
          </button>
        </div>

        <ul id={listboxId} role="listbox" className="srs-search__list" hidden={!showList} aria-label="Search suggestions">
          {suggestions.map((suggestion, index) => (
            <li
              key={suggestion}
              id={`${id}-option-${index}`}
              role="option"
              aria-selected={index === highlighted}
              className={`srs-search__option${index === highlighted ? " srs-search__option--active" : ""}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(suggestion)}
              onMouseEnter={() => setHighlighted(index)}
            >
              {suggestion}
            </li>
          ))}
        </ul>

        <p className={`srs-search__status${status === "error" ? " srs-search__status--error" : ""}`} role="status" aria-live="polite">
          {statusText}
        </p>
      </form>

      <SearchResults state={results} onRetry={(text) => void runSearch(text)} />
    </div>
  );
}

function SearchResults({ state, onRetry }: { state: ResultsState; onRetry: (query: string) => void }) {
  if (state.kind === "idle") return null;
  if (state.kind === "loading") {
    return (
      <p className="srs-search__results" role="status" aria-live="polite">
        Searching for “{state.query}”…
      </p>
    );
  }
  if (state.kind === "error") {
    return (
      <div className="srs-search__results srs-search__results--error" role="alert">
        <p>{state.message}</p>
        {state.query.length >= MIN_QUERY_LENGTH && (
          <button type="button" onClick={() => onRetry(state.query)}>
            Try again
          </button>
        )}
      </div>
    );
  }

  const { collaborators = [], transactions = [], disputes = [] } = state.data ?? {};
  const total = collaborators.length + transactions.length + disputes.length;
  return (
    <section className="srs-search__results" aria-label={`Search results for ${state.query}`}>
      <p role="status" aria-live="polite">
        {total === 0 ? `No results for “${state.query}”.` : `${total} result${total === 1 ? "" : "s"} for “${state.query}”.`}
      </p>
      {collaborators.length > 0 && (
        <ResultGroup title="Collaborators" items={collaborators.map((c) => c.name || c.walletAddress)} />
      )}
      {transactions.length > 0 && (
        <ResultGroup title="Transactions" items={transactions.map((t) => `${t.type ?? "tx"} · ${t.txHash}`)} />
      )}
      {disputes.length > 0 && (
        <ResultGroup title="Disputes" items={disputes.map((d) => `${d.ticketId} · ${d.status ?? d.category ?? ""}`)} />
      )}
    </section>
  );
}

function ResultGroup({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="srs-search__group">
      <h3>{title}</h3>
      <ul>
        {items.map((item, index) => (
          <li key={`${item}-${index}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export default Search;
