import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CopyButton } from "./CopyButton";

const CONTRACT_ADDRESS = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

describe("CopyButton", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("copies the exact address and shows copied feedback", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(<CopyButton value={CONTRACT_ADDRESS} label="contract address" />);

    const button = screen.getByRole("button", { name: "Copy contract address" });
    fireEvent.click(button);

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(CONTRACT_ADDRESS));
    expect(screen.getByRole("button", { name: "Copied to clipboard" })).toBeInTheDocument();
  });

  it("is operable with the keyboard", () => {
    render(<CopyButton value={CONTRACT_ADDRESS} label="contract address" />);

    const button = screen.getByRole("button", { name: "Copy contract address" });
    button.focus();
    expect(button).toHaveFocus();
  });
});
