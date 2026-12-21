/**
 * DevErrorTrigger (#1613)
 *
 * Development-only way to check that error boundaries catch render errors.
 * Opening the app with `?simulate-error=app` throws inside the app-level
 * boundary; `?simulate-error=feature` throws inside the current page's
 * feature boundary. In production builds `import.meta.env.DEV` is false, so
 * this always renders nothing and is removed by the bundler.
 */
export function DevErrorTrigger({ scope }: { scope: "app" | "feature" }): null {
  if (
    import.meta.env.DEV &&
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("simulate-error") === scope
  ) {
    throw new Error(`Simulated ${scope} render error (simulate-error=${scope})`);
  }
  return null;
}
