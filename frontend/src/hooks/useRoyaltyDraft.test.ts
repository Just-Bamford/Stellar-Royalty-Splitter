import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useRoyaltyDraft, draftStorageKey } from "./useRoyaltyDraft";

const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const DRAFT_KEY = draftStorageKey(CONTRACT_ID);

const VALID_ADDRESS_A = `GAPTAQKSMN2ILFVHXDE5V274BUPC6QCRMJZYJFNGW7ENT2X3BQOS4M3C`;
const VALID_ADDRESS_B = `GA7E6YDRQKJ2JNOG27UPSCQ3FQ6U4X3QQGJKHNGF23T7QCI2FM6E3W2P`;

const validCollaborators = [
  { address: VALID_ADDRESS_A, basisPoints: "60" },
  { address: VALID_ADDRESS_B, basisPoints: "40" },
];

function renderDraftHook(
  contractId = CONTRACT_ID,
  collaborators = [{ address: "", basisPoints: "" }],
  onRestore = vi.fn<(c: { address: string; basisPoints: string }[]) => void>(),
) {
  return renderHook(
    ({
      cid,
      cols,
      restore,
    }: {
      cid: string;
      cols: typeof collaborators;
      restore: typeof onRestore;
    }) => useRoyaltyDraft(cid, cols, restore),
    { initialProps: { cid: contractId, cols: collaborators, restore: onRestore } },
  );
}

describe("useRoyaltyDraft — autosave (#1542)", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("returns null pendingDraft when localStorage is empty", () => {
    const { result } = renderDraftHook();
    expect(result.current.pendingDraft).toBeNull();
  });

  test("autosaves collaborators to the contractId-scoped key after the debounce delay", async () => {
    const { rerender } = renderDraftHook();

    rerender({ cid: CONTRACT_ID, cols: validCollaborators, restore: vi.fn() });

    act(() => {
      vi.advanceTimersByTime(5100);
    });

    const raw = localStorage.getItem(DRAFT_KEY);
    expect(raw).not.toBeNull();
    const saved = JSON.parse(raw!);
    expect(saved.collaborators).toHaveLength(2);
    expect(saved.collaborators[0].address).toBe(VALID_ADDRESS_A);
  });

  test("does not save when all collaborators are empty", () => {
    const { rerender } = renderDraftHook();

    rerender({ cid: CONTRACT_ID, cols: [{ address: "", basisPoints: "" }], restore: vi.fn() });

    act(() => {
      vi.advanceTimersByTime(5100);
    });

    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  test("saved draft includes a savedAt timestamp", () => {
    const { rerender } = renderDraftHook();
    rerender({ cid: CONTRACT_ID, cols: validCollaborators, restore: vi.fn() });

    act(() => {
      vi.advanceTimersByTime(5100);
    });

    const saved = JSON.parse(localStorage.getItem(DRAFT_KEY)!);
    expect(typeof saved.savedAt).toBe("string");
    expect(new Date(saved.savedAt).toString()).not.toBe("Invalid Date");
  });

  test("does not write to a different contractId's key", () => {
    const otherKey = draftStorageKey("COTHER");
    const { rerender } = renderDraftHook();

    rerender({ cid: CONTRACT_ID, cols: validCollaborators, restore: vi.fn() });

    act(() => {
      vi.advanceTimersByTime(5100);
    });

    expect(localStorage.getItem(otherKey)).toBeNull();
  });
});

describe("useRoyaltyDraft — restore (#1542)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  function seedDraft(contractId = CONTRACT_ID, collaborators = validCollaborators) {
    localStorage.setItem(
      draftStorageKey(contractId),
      JSON.stringify({ collaborators, savedAt: new Date().toISOString() }),
    );
  }

  test("exposes pendingDraft when a valid draft exists in localStorage", () => {
    seedDraft();
    const { result } = renderDraftHook();
    expect(result.current.pendingDraft).not.toBeNull();
    expect(result.current.pendingDraft?.collaborators).toHaveLength(2);
  });

  test("acceptDraft calls onRestore with draft collaborators", () => {
    seedDraft();
    const onRestore = vi.fn();
    const { result } = renderDraftHook(
      CONTRACT_ID,
      undefined,
      onRestore as unknown as Parameters<typeof renderDraftHook>[2],
    );

    act(() => {
      result.current.acceptDraft();
    });

    expect(onRestore).toHaveBeenCalledWith(validCollaborators);
  });

  test("acceptDraft clears pendingDraft", () => {
    seedDraft();
    const { result } = renderDraftHook();

    act(() => {
      result.current.acceptDraft();
    });

    expect(result.current.pendingDraft).toBeNull();
  });

  test("acceptDraft removes the draft from localStorage", () => {
    seedDraft();
    const { result } = renderDraftHook();

    act(() => {
      result.current.acceptDraft();
    });

    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  test("discardDraft clears pendingDraft without calling onRestore", () => {
    seedDraft();
    const onRestore = vi.fn();
    const { result } = renderDraftHook(
      CONTRACT_ID,
      undefined,
      onRestore as unknown as Parameters<typeof renderDraftHook>[2],
    );

    act(() => {
      result.current.discardDraft();
    });

    expect(result.current.pendingDraft).toBeNull();
    expect(onRestore).not.toHaveBeenCalled();
  });

  test("discardDraft removes the draft from localStorage", () => {
    seedDraft();
    const { result } = renderDraftHook();

    act(() => {
      result.current.discardDraft();
    });

    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  test("clearSavedDraft removes the draft from localStorage (#1542 — cleared after submission)", () => {
    seedDraft();
    const { result } = renderDraftHook();

    act(() => {
      result.current.clearSavedDraft();
    });

    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(result.current.pendingDraft).toBeNull();
    expect(result.current.savedAt).toBeNull();
  });

  test("does not restore a draft seeded under a different contractId (#1542 — key scoping)", () => {
    seedDraft("COTHER");
    const { result } = renderDraftHook(CONTRACT_ID);
    expect(result.current.pendingDraft).toBeNull();
  });

  test("draft recovery survives a simulated restart (mount from cold localStorage)", () => {
    // Simulate: user typed data, draft was saved, then browser closed and
    // reopened (hook remounts with same contractId and empty collaborators).
    seedDraft();
    const { result } = renderDraftHook(CONTRACT_ID, [{ address: "", basisPoints: "" }]);
    expect(result.current.pendingDraft).not.toBeNull();
    expect(result.current.pendingDraft?.collaborators[0].address).toBe(VALID_ADDRESS_A);
  });
});

describe("useRoyaltyDraft — validation (#1542)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test("ignores a draft where collaborators is not an array", () => {
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        collaborators: "bad",
        savedAt: new Date().toISOString(),
      }),
    );
    const { result } = renderDraftHook();
    expect(result.current.pendingDraft).toBeNull();
  });

  test("ignores a draft with an invalid Stellar address", () => {
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        collaborators: [{ address: "NOT_VALID", basisPoints: "100" }],
        savedAt: new Date().toISOString(),
      }),
    );
    const { result } = renderDraftHook();
    expect(result.current.pendingDraft).toBeNull();
  });

  test("corrupted draft (invalid JSON) logs console.warn and does not crash (#1542)", () => {
    localStorage.setItem(DRAFT_KEY, "{ broken json");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { result } = renderDraftHook();

    expect(result.current.pendingDraft).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Failed to parse draft"),
      expect.anything(),
    );

    warnSpy.mockRestore();
  });

  test("ignores a draft with an empty collaborators array", () => {
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ collaborators: [], savedAt: new Date().toISOString() }),
    );
    const { result } = renderDraftHook();
    expect(result.current.pendingDraft).toBeNull();
  });
});

describe("useRoyaltyDraft — quota exceeded (#1542)", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("logs console.warn and does not crash when localStorage.setItem throws QuotaExceededError", () => {
    const quotaError = new DOMException("QuotaExceededError", "QuotaExceededError");
    const setItemSpy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw quotaError;
      });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { rerender } = renderDraftHook();

    // Trigger an autosave by pushing valid collaborators.
    rerender({ cid: CONTRACT_ID, cols: validCollaborators, restore: vi.fn() });

    act(() => {
      vi.advanceTimersByTime(5100);
    });

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Could not save draft"),
      expect.anything(),
    );

    setItemSpy.mockRestore();
    warnSpy.mockRestore();
  });
});

describe("useRoyaltyDraft — draft key format (#1542)", () => {
  test("draftStorageKey returns draft_royalty_<contractId>", () => {
    expect(draftStorageKey("CTEST")).toBe("draft_royalty_CTEST");
    expect(draftStorageKey(CONTRACT_ID)).toBe(`draft_royalty_${CONTRACT_ID}`);
  });
});
