import { render, screen, fireEvent } from "@testing-library/react";
import { describe, beforeEach, test, expect, vi } from "vitest";

vi.mock("../../context/NotificationContext", () => ({
  useNotifications: vi.fn(),
}));

import { NotificationBell } from "../NotificationBell";
import { useNotifications } from "../../context/NotificationContext";

function buildMock(notifications: any[]) {
  return {
    notifications,
    unreadCount: notifications.filter((n) => !n.read).length,
    markAsRead: vi.fn((id: string) => {
      const target = notifications.find((n) => n.id === id);
      if (target) target.read = true;
    }),
    clearAllNotifications: vi.fn(),
  };
}

function openDropdown() {
  fireEvent.click(screen.getByRole("button", { name: /notifications/i }));
}

describe("NotificationBell read/unread styling (#1568)", () => {
  beforeEach(() => {
    vi.mocked(useNotifications).mockReset();
  });

  test("unread notifications get the is-unread class and read ones get is-read", () => {
    vi.mocked(useNotifications).mockReturnValue(
      buildMock([
        { id: "1", type: "info", title: "Unread one", message: "msg", timestamp: Date.now(), read: false },
        { id: "2", type: "info", title: "Read one", message: "msg", timestamp: Date.now(), read: true },
      ]) as any,
    );

    render(<NotificationBell />);
    openDropdown();

    const unreadItem = screen.getByText("Unread one").closest(".notification-item");
    const readItem = screen.getByText("Read one").closest(".notification-item");

    expect(unreadItem?.className).toContain("is-unread");
    expect(unreadItem?.className).not.toContain("is-read");
    expect(readItem?.className).toContain("is-read");
    expect(readItem?.className).not.toContain("is-unread");
  });

  test("the type-specific class is preserved alongside the read/unread class", () => {
    vi.mocked(useNotifications).mockReturnValue(
      buildMock([
        { id: "1", type: "failed", title: "Unread one", message: "msg", timestamp: Date.now(), read: false },
      ]) as any,
    );

    render(<NotificationBell />);
    openDropdown();

    const item = screen.getByText("Unread one").closest(".notification-item");
    expect(item?.className).toContain("notification-item--failed");
    expect(item?.className).toContain("is-unread");
  });

  test("clicking a notification marks it as read via markAsRead", () => {
    const mock = buildMock([
      { id: "1", type: "info", title: "Click me", message: "msg", timestamp: Date.now(), read: false },
    ]);
    vi.mocked(useNotifications).mockReturnValue(mock as any);

    render(<NotificationBell />);
    openDropdown();

    const item = screen.getByText("Click me").closest(".notification-item");
    expect(item?.className).toContain("is-unread");

    fireEvent.click(item as HTMLElement);

    expect(mock.markAsRead).toHaveBeenCalledWith("1");
  });

  test("the unread badge count reflects only unread notifications", () => {
    vi.mocked(useNotifications).mockReturnValue(
      buildMock([
        { id: "1", type: "info", title: "A", message: "msg", timestamp: Date.now(), read: false },
        { id: "2", type: "info", title: "B", message: "msg", timestamp: Date.now(), read: false },
        { id: "3", type: "info", title: "C", message: "msg", timestamp: Date.now(), read: true },
      ]) as any,
    );

    render(<NotificationBell />);

    expect(screen.getByLabelText("2 unread notifications")).toBeDefined();
  });
});
