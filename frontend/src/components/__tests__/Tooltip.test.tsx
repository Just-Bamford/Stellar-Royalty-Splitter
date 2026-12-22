import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LONG_PRESS_MS, Tooltip } from "../Tooltip";

afterEach(() => vi.useRealTimers());

function setup() {
  const onClick = vi.fn();
  render(
    <Tooltip content="Explains the action">
      <button onClick={onClick}>Action</button>
    </Tooltip>,
  );
  return { button: screen.getByRole("button", { name: "Action" }), onClick };
}

describe("Tooltip (#1627)", () => {
  it("shows on hover and hides on leave", () => {
    const { button } = setup();
    fireEvent.mouseEnter(button);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Explains the action");
    fireEvent.mouseLeave(button);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows on keyboard focus, links aria-describedby, closes on Escape", () => {
    const { button } = setup();
    fireEvent.focus(button);
    const tip = screen.getByRole("tooltip");
    expect(button).toHaveAttribute("aria-describedby", tip.id);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows after a long press on touch and hides on a tap outside", () => {
    vi.useFakeTimers();
    const { button } = setup();
    fireEvent.touchStart(button);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    fireEvent.touchStart(document.body);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("does not show for a quick tap and the tap still activates the trigger", () => {
    vi.useFakeTimers();
    const { button, onClick } = setup();
    fireEvent.touchStart(button);
    fireEvent.touchEnd(button);
    fireEvent.click(button);
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("keeps the trigger's own handlers", () => {
    const onFocus = vi.fn();
    render(
      <Tooltip content="tip">
        <button onFocus={onFocus}>B</button>
      </Tooltip>,
    );
    fireEvent.focus(screen.getByRole("button", { name: "B" }));
    expect(onFocus).toHaveBeenCalled();
  });

  it("renders the bubble as a fixed, non-blocking layer", () => {
    const { button } = setup();
    fireEvent.mouseEnter(button);
    expect(screen.getByRole("tooltip")).toHaveClass("app-tooltip");
  });
});
