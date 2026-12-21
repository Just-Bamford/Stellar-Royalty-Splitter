import { describe, test, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { UpdatePrompt, notifyUpdateAvailable, resetUpdatePrompt } from "./UpdatePrompt";

describe("UpdatePrompt (#1615)", () => {
  beforeEach(() => resetUpdatePrompt());

  test("renders nothing until an update is available", () => {
    render(<UpdatePrompt />);
    expect(screen.queryByTestId("update-prompt")).toBeNull();
  });

  test("shows the notice and applies the update on Refresh", () => {
    const apply = vi.fn();
    render(<UpdatePrompt />);
    act(() => notifyUpdateAvailable(apply));
    expect(screen.getByText("A new version is available.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(apply).toHaveBeenCalledTimes(1);
  });

  test("shows an update announced before it mounted, and can be dismissed", () => {
    notifyUpdateAvailable(vi.fn());
    render(<UpdatePrompt />);
    expect(screen.getByTestId("update-prompt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss update notice" }));
    expect(screen.queryByTestId("update-prompt")).toBeNull();
  });
});
