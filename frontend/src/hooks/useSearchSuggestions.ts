import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { cacheSuggestions, localSuggestions, mergeSuggestions } from "../lib/search-cache";

/**
 * Search-as-you-type suggestions that stay usable when the API is slow or
 * down (#1610).
 *
 * - Recent and cached suggestions show immediately on every keystroke, so
 *   something appears well within 300 ms even before the network answers.
 * - The API is called DEBOUNCE_MS after typing stops (one request per pause,
 *   not per keystroke). Results are merged in and cached for offline use.
 * - If the API has not answered LOADING_DELAY_MS after the keystroke, a
 *   loading state is shown.
 * - After TIMEOUT_MS the request is aborted and an error is shown; the cached
 *   suggestions stay, and the user can still submit the typed query.
 * - Offline, the API is skipped and only local suggestions are offered.
 */

export const DEBOUNCE_MS = 200;
export const LOADING_DELAY_MS = 500;
export const TIMEOUT_MS = 3000;
export const MIN_QUERY_LENGTH = 2;
export const SUGGESTION_LIMIT = 8;

export type SuggestionStatus = "idle" | "loading" | "ready" | "error" | "offline";

export type SuggestionFetcher = (prefix: string, signal: AbortSignal) => Promise<string[]>;

export const defaultSuggestionFetcher: SuggestionFetcher = async (prefix, signal) => {
  const response = await api.getSearchSuggestions(prefix, { limit: SUGGESTION_LIMIT, signal });
  return (response?.data ?? []).map((item) => item.query).filter((item): item is string => typeof item === "string");
};

function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

export interface SearchSuggestionsState {
  suggestions: string[];
  status: SuggestionStatus;
  /** True once the API has been pending longer than LOADING_DELAY_MS. */
  loading: boolean;
  error: string | null;
  online: boolean;
}

export function useSearchSuggestions(
  query: string,
  fetcher: SuggestionFetcher = defaultSuggestionFetcher
): SearchSuggestionsState {
  const [online, setOnline] = useState(isOnline);
  const [state, setState] = useState<Omit<SearchSuggestionsState, "online">>(() => ({
    suggestions: localSuggestions(query, SUGGESTION_LIMIT),
    status: "idle",
    loading: false,
    error: null,
  }));
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    const update = () => setOnline(isOnline());
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    const trimmed = query.trim();
    const local = localSuggestions(trimmed, SUGGESTION_LIMIT);

    if (trimmed.length < MIN_QUERY_LENGTH) {
      setState({ suggestions: local, status: "idle", loading: false, error: null });
      return;
    }
    if (!online) {
      setState({ suggestions: local, status: "offline", loading: false, error: null });
      return;
    }

    setState((previous) => ({ ...previous, suggestions: local, status: "loading", loading: false, error: null }));

    const controller = new AbortController();
    let settled = false;
    const failWith = (error: string) => {
      settled = true;
      setState({ suggestions: local, status: "error", loading: false, error });
    };

    const loadingTimer = setTimeout(() => {
      if (!settled) setState((previous) => ({ ...previous, loading: true }));
    }, LOADING_DELAY_MS);

    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    const debounceTimer = setTimeout(() => {
      // Give up even if the fetcher ignores the abort signal.
      timeoutTimer = setTimeout(() => {
        if (settled) return;
        controller.abort();
        failWith("Suggestions are taking too long. Press Enter to search anyway.");
      }, TIMEOUT_MS);

      fetcherRef
        .current(trimmed, controller.signal)
        .then((remote) => {
          if (settled) return;
          settled = true;
          cacheSuggestions(trimmed, remote);
          setState({
            suggestions: mergeSuggestions(local, remote, SUGGESTION_LIMIT),
            status: "ready",
            loading: false,
            error: null,
          });
        })
        .catch(() => {
          // Superseded by newer typing, or already timed out.
          if (settled) return;
          failWith("Suggestions are unavailable right now. Press Enter to search anyway.");
        })
        .finally(() => clearTimeout(timeoutTimer));
    }, DEBOUNCE_MS);

    return () => {
      settled = true;
      clearTimeout(debounceTimer);
      clearTimeout(loadingTimer);
      clearTimeout(timeoutTimer);
      controller.abort();
    };
  }, [query, online]);

  return { ...state, online };
}
