import { useLayoutEffect } from "react";
import { createRenderTracker, defaultReporter, type MetricReporter } from "../lib/performance";

/**
 * Times each render of the calling component, from the start of its render
 * function to the layout-effect commit, and reports renders slower than the
 * RENDER budget (#1609). Unlike React's <Profiler>, this also works in
 * production builds.
 */
export function useRenderTiming(componentId: string, report: MetricReporter = defaultReporter): void {
  const start = typeof performance !== "undefined" ? performance.now() : 0;
  useLayoutEffect(() => {
    if (typeof performance === "undefined") return;
    createRenderTracker(report)(componentId, "commit", performance.now() - start);
  });
}
