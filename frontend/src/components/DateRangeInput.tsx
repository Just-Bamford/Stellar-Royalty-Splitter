/**
 * Start/end date range input (#1622).
 *
 * Uses native `<input type="date">` so mobile browsers show their own picker.
 * Each side limits the other (the end can't be before the start), typed values
 * are validated (including leap days), and a Clear button resets both dates to
 * unset. Invalid ranges are announced and reported through `onValidityChange`
 * so the parent can block Apply/Export.
 */
import { useEffect, useId } from "react";
import { DateRangeValue, validateDateRange } from "../lib/date-input";
import "./DateRangeInput.css";

export interface DateRangeInputProps {
  value: DateRangeValue;
  onChange: (value: DateRangeValue) => void;
  /** Earliest selectable date (YYYY-MM-DD). */
  min?: string;
  /** Latest selectable date (YYYY-MM-DD). */
  max?: string;
  startLabel?: string;
  endLabel?: string;
  labelClassName?: string;
  inputClassName?: string;
  disabled?: boolean;
  onValidityChange?: (valid: boolean) => void;
}

export function DateRangeInput({
  value,
  onChange,
  min,
  max,
  startLabel = "From",
  endLabel = "To",
  labelClassName = "date-range-label",
  inputClassName = "date-range-input",
  disabled = false,
  onValidityChange,
}: DateRangeInputProps) {
  const id = useId();
  const error = validateDateRange(value, { min, max });
  const errorId = `${id}-error`;

  useEffect(() => {
    onValidityChange?.(error === null);
  }, [error, onValidityChange]);

  const describedBy = error ? errorId : undefined;
  const hasValue = value.startDate !== "" || value.endDate !== "";

  return (
    <div className="date-range" role="group" aria-label={`${startLabel} – ${endLabel} date range`}>
      <label className={labelClassName}>
        {startLabel}
        <input
          type="date"
          className={inputClassName}
          value={value.startDate}
          min={min}
          max={value.endDate || max}
          placeholder="YYYY-MM-DD"
          pattern="\d{4}-\d{2}-\d{2}"
          disabled={disabled}
          aria-invalid={error !== null && value.startDate !== ""}
          aria-describedby={describedBy}
          onChange={(e) => onChange({ ...value, startDate: e.target.value })}
        />
      </label>
      <label className={labelClassName}>
        {endLabel}
        <input
          type="date"
          className={inputClassName}
          value={value.endDate}
          min={value.startDate || min}
          max={max}
          placeholder="YYYY-MM-DD"
          pattern="\d{4}-\d{2}-\d{2}"
          disabled={disabled}
          aria-invalid={error !== null && value.endDate !== ""}
          aria-describedby={describedBy}
          onChange={(e) => onChange({ ...value, endDate: e.target.value })}
        />
      </label>
      <button
        type="button"
        className="date-range-clear"
        disabled={disabled || !hasValue}
        onClick={() => onChange({ startDate: "", endDate: "" })}
      >
        Clear dates
      </button>
      {error && (
        <p id={errorId} className="date-range-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
