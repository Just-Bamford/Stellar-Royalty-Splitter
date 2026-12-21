import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";
import { toast } from "react-toastify";
import {
  NotificationProvider,
  useNotifications,
  ERROR_AUTO_CLOSE_MS,
  SUCCESS_AUTO_CLOSE_MS,
  MAX_VISIBLE_TOASTS,
} from "./NotificationContext";

// src/test/setup.ts mocks NotificationContext globally; this suite needs the real provider.
vi.unmock("./NotificationContext");

// The notification provider is tested against the toast API, so the calls
// (options and ids) are recorded here instead of rendering the toast DOM.
const recorded = vi.hoisted(() => {
  type Call = { kind: string; message: unknown; options: Record<string, unknown>; id: string };
  const calls: Call[] = [];
  let counter = 0;
  const make = (kind: string) =>
    vi.fn((message: unknown, options: Record<string, unknown> = {}) => {
      const id = `toast-${++counter}`;
      calls.push({ kind, message, options, id });
      return id;
    });
  return { calls, make, reset: () => (counter = 0) };
});

vi.mock("react-toastify", () => {
  const generic = recorded.make("default");
  const dismiss = vi.fn();
  return {
    toast: Object.assign(generic, {
      info: recorded.make("info"),
      success: recorded.make("success"),
      error: recorded.make("error"),
      dismiss,
    }),
    ToastContainer: () => null,
  };
});

vi.mock("react-toastify/dist/ReactToastify.css", () => ({}));

let api: ReturnType<typeof useNotifications> | null = null;

function Probe() {
  api = useNotifications();
  return null;
}

function renderProvider() {
  return render(
    <NotificationProvider>
      <Probe />
    </NotificationProvider>,
  );
}

const add = (type: "confirmed" | "failed" | "info", title: string) =>
  act(() => {
    api?.addNotification({ type, title, message: `${title} message`, read: false } as never);
  });

describe("notification toasts (#1639)", () => {
  beforeEach(() => {
    localStorage.clear();
    recorded.calls.length = 0;
    recorded.reset();
    api = null;
    vi.mocked(toast.dismiss).mockClear();
  });

  it("success notifications auto-close after 5 seconds", () => {
    renderProvider();
    add("confirmed", "Saved");
    const call = recorded.calls.find((c) => c.kind === "success");
    expect(call?.options.autoClose).toBe(SUCCESS_AUTO_CLOSE_MS);
    expect(SUCCESS_AUTO_CLOSE_MS).toBe(5000);
  });

  it("error notifications stay for 10 seconds and then close", () => {
    renderProvider();
    add("failed", "Payment");
    const call = recorded.calls.find((c) => c.kind === "error");
    expect(call?.options.autoClose).toBe(ERROR_AUTO_CLOSE_MS);
    expect(ERROR_AUTO_CLOSE_MS).toBe(10000);
  });

  it("every notification has a close button", () => {
    renderProvider();
    add("confirmed", "A");
    add("failed", "B");
    add("info", "C");
    expect(recorded.calls).toHaveLength(3);
    for (const call of recorded.calls) {
      expect(call.options.closeButton).toBe(true);
    }
  });

  it("at most three toasts are visible, and the oldest is replaced", () => {
    renderProvider();
    add("info", "one");
    add("info", "two");
    add("info", "three");
    expect(toast.dismiss).not.toHaveBeenCalled();

    add("info", "four");

    expect(MAX_VISIBLE_TOASTS).toBe(3);
    expect(toast.dismiss).toHaveBeenCalledTimes(1);
    expect(toast.dismiss).toHaveBeenCalledWith(recorded.calls[0].id);
  });

  it("closing a toast frees its slot without replacing another", () => {
    renderProvider();
    add("info", "one");
    add("info", "two");
    add("info", "three");

    // The user closes the first toast with its close button.
    act(() => {
      (recorded.calls[0].options.onClose as () => void)();
    });
    add("info", "four");

    expect(toast.dismiss).not.toHaveBeenCalled();
  });

  it("closing a toast still keeps the notification in the history", () => {
    renderProvider();
    add("confirmed", "Kept");
    act(() => {
      (recorded.calls[0].options.onClose as () => void)();
    });
    expect(api?.notifications.map((n) => n.title)).toContain("Kept");
  });
});
