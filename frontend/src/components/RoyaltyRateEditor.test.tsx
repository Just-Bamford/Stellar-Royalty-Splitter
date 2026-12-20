import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import RoyaltyRateEditor from "./RoyaltyRateEditor";

describe("RoyaltyRateEditor", () => {
  test("accepts numeric values and updates validation", () => {
    const onChange = vi.fn();
    render(<RoyaltyRateEditor value="50" onChange={onChange} />);

    fireEvent.change(screen.getByLabelText("Royalty Rate"), {
      target: { value: "75.5" },
    });
    expect(onChange).toHaveBeenCalledWith("75.5");
  });

  test("rejects negative, non-numeric, and out-of-range values", () => {
    const onChange = vi.fn();
    render(<RoyaltyRateEditor value="-5" onChange={onChange} />);

    expect(screen.getByRole("alert").textContent).toBe(
      "Rate must be between 0 and 100%",
    );

    fireEvent.change(screen.getByLabelText("Royalty Rate"), {
      target: { value: "abc" },
    });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Royalty Rate"), {
      target: { value: "150" },
    });
    expect(onChange).toHaveBeenCalledWith("150");
  });

  test("blocks invalid keystrokes and paste content", () => {
    render(<RoyaltyRateEditor />);
    const input = screen.getByLabelText("Royalty Rate");

    fireEvent.keyDown(input, { key: "e" });
    fireEvent.keyDown(input, { key: "-" });
    fireEvent.paste(input, {
      clipboardData: { getData: () => "abc" },
    });

    expect(input).not.toHaveValue("abc");
  });
});
