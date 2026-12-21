import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { AccountDeletion } from "./AccountDeletion";
import * as service from "../services/accountDeletion";

vi.mock("../services/accountDeletion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/accountDeletion")>();
  return {
    ...actual,
    exportAccountData: vi.fn(),
    downloadAccountExport: vi.fn(),
    setAccountPassword: vi.fn(),
    requestAccountDeletion: vi.fn(),
    confirmAccountDeletion: vi.fn(),
  };
});

const mocked = vi.mocked(service);

function fillKeyAndPassword(password = "correct horse battery") {
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "key-123" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
}

describe("AccountDeletion (#1634)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("keeps the request button disabled until an API key and password are entered", () => {
    render(<AccountDeletion />);
    const request = screen.getByRole("button", { name: "Request account deletion" });
    expect(request).toBeDisabled();

    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "key-123" } });
    expect(request).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct horse battery" } });
    expect(request).toBeEnabled();
  });

  it("exports the data and downloads it before deletion", async () => {
    const data = {
      exportedAt: "2026-06-01T00:00:00.000Z",
      account: { id: 1, walletAddress: null, role: "collaborator" },
      paymentPreference: null,
      emailDigestSubscription: null,
    };
    mocked.exportAccountData.mockResolvedValue(data);
    render(<AccountDeletion />);
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "key-123" } });

    fireEvent.click(screen.getByRole("button", { name: "Download my data first" }));

    await waitFor(() => expect(mocked.downloadAccountExport).toHaveBeenCalledWith(data));
    expect(mocked.exportAccountData).toHaveBeenCalledWith("key-123");
  });

  it("opens a 24-hour window, then confirms and clears local storage", async () => {
    const onDeleted = vi.fn();
    localStorage.setItem("srs_notification_history", "[]");
    localStorage.setItem("srs_currentPage", "dashboard");
    mocked.requestAccountDeletion.mockResolvedValue({
      requestId: 7,
      status: "pending",
      requestedAt: "2026-06-01T00:00:00.000Z",
      expiresAt: "2026-06-02T00:00:00.000Z",
      confirmWith: "POST /api/v1/accounts/me/deletion/confirm",
    });
    mocked.confirmAccountDeletion.mockResolvedValue({
      status: "deleted",
      requestId: 7,
      deletedAt: "2026-06-01T01:00:00.000Z",
      auditTimestamp: "2026-06-01T01:00:00.000Z",
    });

    render(<AccountDeletion onDeleted={onDeleted} />);
    fillKeyAndPassword();
    fireEvent.change(screen.getByLabelText("Reason (optional)"), { target: { value: "moving on" } });
    fireEvent.click(screen.getByRole("button", { name: "Request account deletion" }));

    expect(await screen.findByText(/Confirm before/)).toBeInTheDocument();
    expect(mocked.requestAccountDeletion).toHaveBeenCalledWith("key-123", {
      password: "correct horse battery",
      reason: "moving on",
    });

    fireEvent.change(screen.getByLabelText("Password to confirm"), { target: { value: "correct horse battery" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm permanent deletion" }));

    expect(await screen.findByText(/everything this app stored in this browser was cleared/)).toBeInTheDocument();
    expect(mocked.confirmAccountDeletion).toHaveBeenCalledWith("key-123", "correct horse battery");
    expect(localStorage.getItem("srs_notification_history")).toBeNull();
    expect(localStorage.getItem("srs_currentPage")).toBeNull();
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("shows the server's rejection when the password is wrong and does not clear data", async () => {
    localStorage.setItem("srs_currentPage", "dashboard");
    mocked.requestAccountDeletion.mockRejectedValue(
      new service.AccountApiError(403, "invalid_password", "Password is incorrect"),
    );
    render(<AccountDeletion />);
    fillKeyAndPassword("wrong password here");

    fireEvent.click(screen.getByRole("button", { name: "Request account deletion" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Password is incorrect");
    expect(screen.queryByText(/Confirm before/)).not.toBeInTheDocument();
    expect(localStorage.getItem("srs_currentPage")).toBe("dashboard");
  });

  it("returns to the request step when the confirmation window has closed", async () => {
    mocked.requestAccountDeletion.mockResolvedValue({
      requestId: 8,
      status: "pending",
      requestedAt: "2026-06-01T00:00:00.000Z",
      expiresAt: "2026-06-02T00:00:00.000Z",
      confirmWith: "POST /api/v1/accounts/me/deletion/confirm",
    });
    mocked.confirmAccountDeletion.mockRejectedValue(
      new service.AccountApiError(410, "deletion_window_expired", "expired"),
    );
    render(<AccountDeletion />);
    fillKeyAndPassword();
    fireEvent.click(screen.getByRole("button", { name: "Request account deletion" }));
    await screen.findByText(/Confirm before/);

    fireEvent.click(screen.getByRole("button", { name: "Confirm permanent deletion" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The 24-hour confirmation window has closed");
    expect(screen.getByRole("button", { name: "Request account deletion" })).toBeInTheDocument();
  });

  it("offers password setup when the account has no password yet", async () => {
    mocked.requestAccountDeletion.mockRejectedValue(
      new service.AccountApiError(409, "password_not_set", "Set an account password first"),
    );
    render(<AccountDeletion />);
    fillKeyAndPassword();
    fireEvent.click(screen.getByRole("button", { name: "Request account deletion" }));

    expect(await screen.findByLabelText(/Set an account password/)).toBeInTheDocument();
  });
});
