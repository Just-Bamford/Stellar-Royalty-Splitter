import { describe, expect, test, vi } from "vitest";
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { DateRangeInput } from "../DateRangeInput";
import type { DateRangeValue } from "../../lib/date-input";

function Harness({ initial, onValidityChange }: { initial: DateRangeValue; onValidityChange?: (v: boolean) => void }) {
  const [value, setValue] = useState(initial);
  return <DateRangeInput value={value} onChange={setValue} onValidityChange={onValidityChange} />;
}

describe("DateRangeInput (#1622)", () => {
  test("renders native date inputs so mobile browsers use their own picker", () => {
    render(<Harness initial={{ startDate: "", endDate: "" }} />);
    expect(screen.getByLabelText("From")).toHaveAttribute("type", "date");
    expect(screen.getByLabelText("To")).toHaveAttribute("type", "date");
  });

  test("links min/max so the end can't be picked before the start", () => {
    render(<Harness initial={{ startDate: "2024-02-29", endDate: "2024-03-10" }} />);
    expect(screen.getByLabelText("To")).toHaveAttribute("min", "2024-02-29");
    expect(screen.getByLabelText("From")).toHaveAttribute("max", "2024-03-10");
  });

  test("accepts Feb 29 in a leap year", () => {
    const validity = vi.fn();
    render(<Harness initial={{ startDate: "", endDate: "" }} onValidityChange={validity} />);
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2024-02-29" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(validity).toHaveBeenLastCalledWith(true);
  });

  test("shows an error and reports invalid when the end is before the start", () => {
    const validity = vi.fn();
    render(<Harness initial={{ startDate: "2025-01-01", endDate: "2024-12-31" }} onValidityChange={validity} />);
    expect(screen.getByRole("alert")).toHaveTextContent("End date must be on or after the start date.");
    expect(screen.getByLabelText("To")).toHaveAttribute("aria-invalid", "true");
    expect(validity).toHaveBeenLastCalledWith(false);
  });

  test("rejects an impossible typed date (text-field fallback)", () => {
    render(<Harness initial={{ startDate: "2024-02-30", endDate: "" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/Start date is not a valid date/);
  });

  test("the Clear button resets both dates to unset", () => {
    const validity = vi.fn();
    render(<Harness initial={{ startDate: "2025-01-01", endDate: "2024-12-31" }} onValidityChange={validity} />);
    fireEvent.click(screen.getByRole("button", { name: "Clear dates" }));
    expect(screen.getByLabelText("From")).toHaveValue("");
    expect(screen.getByLabelText("To")).toHaveValue("");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(validity).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("button", { name: "Clear dates" })).toBeDisabled();
  });
});
