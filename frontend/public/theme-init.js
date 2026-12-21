// Applies the saved theme before the first paint (#1638).
//
// Loaded as a classic, synchronous script from the <head> of index.html, so
// it runs before the app bundle and before React mounts. It reads the same
// localStorage key ("theme") that ThemeContext and the UI store write, and
// falls back to the OS colour scheme when no choice has been saved. Keep the
// key and the values in sync with src/store/uiStore.ts.
(function () {
  var root = document.documentElement;
  var dark = false;
  try {
    var saved = window.localStorage.getItem("theme");
    if (saved) {
      dark = saved === "dark";
    } else if (typeof window.matchMedia === "function") {
      dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
  } catch (err) {
    // Storage can be blocked (privacy modes, sandboxed frames). Use light.
    dark = false;
  }
  root.setAttribute("data-theme", dark ? "dark" : "light");
})();
