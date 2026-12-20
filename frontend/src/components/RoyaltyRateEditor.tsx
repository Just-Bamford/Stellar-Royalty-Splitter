import { useEffect, useState } from "react";
import { getPercentageValidationError } from "../lib/formValidation";

export interface RoyaltyRateEditorProps {
  value?: string | number;
  onChange?: (value: string) => void;
  onValidityChange?: (valid: boolean) => void;
  disabled?: boolean;
  label?: string;
  id?: string;
}

export default function RoyaltyRateEditor({
  value,
  onChange,
  onValidityChange,
  disabled = false,
  label = "Royalty Rate",
  id = "royalty-rate",
}: RoyaltyRateEditorProps) {
  const [internalValue, setInternalValue] = useState(
    value === undefined ? "5" : String(value),
  );

  useEffect(() => {
    if (value !== undefined) setInternalValue(String(value));
  }, [value]);

  const currentValue = value === undefined ? internalValue : String(value);
  const error = getPercentageValidationError(currentValue);

  useEffect(() => {
    onValidityChange?.(!error);
  }, [error, onValidityChange]);

  function update(nextValue: string) {
    if (value === undefined) setInternalValue(nextValue);
    onChange?.(nextValue);
  }

  function handleChange(nextValue: string) {
    if (nextValue === "" || /^(\d*)(\.\d*)?$/.test(nextValue)) {
      update(nextValue);
    }
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      ["Backspace", "Delete", "ArrowLeft", "ArrowRight", "Tab", "Home", "End"].includes(event.key)
    ) {
      return;
    }

    if (!/[\d.]/.test(event.key) || event.key.length !== 1) {
      event.preventDefault();
    }
  }

  function handlePaste(event: React.ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text").trim();
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(pasted)) {
      event.preventDefault();
      update("");
      return;
    }

    const num = Number(pasted);
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      event.preventDefault();
      update("");
    }
  }

  return (
    <div className="form-group">
      <label htmlFor={id}>{label}</label>
      <div className="input-with-label">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          value={currentValue}
          onChange={(event) => handleChange(event.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          disabled={disabled}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        <span className="rate-display">{currentValue}%</span>
      </div>
      {error && (
        <small id={`${id}-error`} className="field-error" role="alert">
          {error}
        </small>
      )}
    </div>
  );
}
