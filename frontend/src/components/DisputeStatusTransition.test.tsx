import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { DisputeDetail } from "./DisputeDetail";
import { defaultDisputes } from "../hooks/queries/useDisputes";

/**
 * Covers #1570: dispute status transitions no longer leave the UI looking
 * frozen when the underlying call is slow, hangs, or fails, and rapid
 * repeat clicks don't fire a second request.
 */
describe("DisputeDetail status transition", () => {
  const dispute = defaultDisputes[0];

  function renderDetail(onStatusChange: (id: string, status: string, note?: string) => Promise<void>) {
    return render(
      <DisputeDetail
        dispute={dispute}
        onClose={vi.fn()}
        onStatusChange={onStatusChange as never}
      />,
    );
  }

  it("shows a loading label and disables the buttons while the transition is in flight", async () => {
    let resolveTransition: () => void = () => {};
    const onStatusChange = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveTransition = resolve;
        }),
    );

    renderDetail(onStatusChange);
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));

    const resolveButton = await screen.findByRole("button", { name: "Resolving\u2026" });
    expect(resolveButton).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clawback" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reopen" })).toBeDisabled();

    resolveTransition();
    await waitFor(() => expect(onStatusChange).toHaveBeenCalledTimes(1));
  });

  it("ignores rapid repeat clicks on the same action while one is in flight", async () => {
    let resolveTransition: () => void = () => {};
    const onStatusChange = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveTransition = resolve;
        }),
    );

    renderDetail(onStatusChange);
    const resolveButton = screen.getByRole("button", { name: "Resolve" });
    fireEvent.click(resolveButton);
    await screen.findByRole("button", { name: "Resolving\u2026" });
    fireEvent.click(screen.getByRole("button", { name: "Resolving\u2026" }));
    fireEvent.click(screen.getByRole("button", { name: "Resolving\u2026" }));

    resolveTransition();
    await waitFor(() => expect(onStatusChange).toHaveBeenCalledTimes(1));
  });

  it("shows an error and re-enables the buttons after the transition times out", async () => {
    vi.useFakeTimers();
    try {
      const onStatusChange = vi.fn(() => new Promise<void>(() => {})); // never resolves

      renderDetail(onStatusChange);
      fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
      await vi.advanceTimersByTimeAsync(30_000);

      expect(
        screen.getByText("This is taking longer than expected. Please try again."),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Resolve" })).not.toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows retrying after a failed transition", async () => {
    const onStatusChange = vi
      .fn()
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce(undefined);

    renderDetail(onStatusChange);
    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));

    await screen.findByText("Network error");
    expect(screen.getByRole("button", { name: "Resolve" })).not.toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(onStatusChange).toHaveBeenCalledTimes(2));
  });
});
