import { useCallback, useEffect, useState } from "react";
import type { FormStatusType } from "../components/FormStatus";

interface FormStatusState {
  type: FormStatusType;
  message: string;
}

function readPersistedError(storageKey: string): FormStatusState | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const stored = window.localStorage.getItem(storageKey);
    if (!stored) {
      return null;
    }

    const parsed: unknown = JSON.parse(stored);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "type" in parsed &&
      parsed.type === "error" &&
      "message" in parsed &&
      typeof parsed.message === "string"
    ) {
      return { type: "error", message: parsed.message };
    }
    console.warn("Ignoring a malformed saved form error.");
  } catch (error) {
    console.warn("Could not restore a saved form error.", error);
  }

  return null;
}

function clearPersistedStatus(storageKey: string) {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.removeItem(storageKey);
  } catch (error) {
    console.warn("Could not clear a saved form error.", error);
  }
}

export function useFormStatus(storageKey: string, clearAfterMs = 5000) {
  const [status, setStatusState] = useState<FormStatusState | null>(() =>
    readPersistedError(storageKey),
  );

  useEffect(() => {
    setStatusState(readPersistedError(storageKey));
  }, [storageKey]);

  useEffect(() => {
    if (!status) {
      return;
    }

    // Errors stay visible until the user dismisses them or a new status
    // replaces them — auto-clearing would hide messages they still need (#1236).
    if (status.type === "error") {
      return;
    }

    const timer = window.setTimeout(() => {
      setStatusState(null);
    }, clearAfterMs);

    return () => window.clearTimeout(timer);
  }, [status, clearAfterMs]);

  const setStatus = useCallback((type: FormStatusType, message: string) => {
    const nextStatus = { type, message };
    setStatusState(nextStatus);

    if (type === "error" && typeof window !== "undefined") {
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(nextStatus));
      } catch (error) {
        console.warn("Could not save a form error.", error);
      }
    } else if (type !== "error") {
      clearPersistedStatus(storageKey);
    }
  }, [storageKey]);

  const clearStatus = useCallback(() => {
    setStatusState(null);
    clearPersistedStatus(storageKey);
  }, [storageKey]);

  return { status, setStatus, clearStatus, dismiss: clearStatus };
}