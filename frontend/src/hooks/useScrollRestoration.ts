import { useEffect, useRef } from "react";

type ScrollPosition = { x: number; y: number; focusId?: string };

const STORAGE_KEY = "srs_scroll_positions";

function readPositions(): Record<string, ScrollPosition> {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "{}") as Record<string, ScrollPosition>;
  } catch {
    return {};
  }
}

function writePosition(page: string) {
  const active = document.activeElement;
  const focusId = active instanceof HTMLElement && active.id ? active.id : undefined;
  const positions = readPositions();
  positions[page] = { x: window.scrollX, y: window.scrollY, focusId };
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(positions));
}

export function useScrollRestoration(page: string) {
  const previousPage = useRef(page);
  const restoring = useRef(false);

  useEffect(() => {
    if (!page) return;
    const positions = readPositions();
    const saved = positions[page];
    restoring.current = true;

    const restore = () => {
      if (saved) {
        window.scrollTo({ left: saved.x, top: saved.y, behavior: "auto" });
        if (saved.focusId) {
          document.getElementById(saved.focusId)?.focus({ preventScroll: true });
        }
      } else {
        window.scrollTo({ left: 0, top: 0, behavior: "auto" });
      }
      restoring.current = false;
    };

    const frame = window.requestAnimationFrame(restore);
    return () => window.cancelAnimationFrame(frame);
  }, [page]);

  useEffect(() => {
    const save = () => {
      if (!restoring.current) writePosition(previousPage.current);
    };
    const handlePageHide = () => save();
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      save();
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, []);

  useEffect(() => {
    previousPage.current = page;
  }, [page]);
}

export function saveScrollPosition(page: string) {
  if (typeof window !== "undefined") writePosition(page);
}
