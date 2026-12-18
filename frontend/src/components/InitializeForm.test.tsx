/**
 * Tests for InitializeForm's validation summary (issue #694) and form reset
 * after successful submission (issue #1525).
 *
 * Run with: cd frontend && npx react-scripts test --watchAll=false --testPathPattern=InitializeForm
 */

import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import "@testing-library/jest-dom";
import { vi, type MockInstance } from "vitest";

vi.mock("../api");
vi.mock("../stellar", () => ({
  signAndSubmitTransaction: vi.fn(),
}));
vi.mock("../context/NetworkContext", () => ({
  useNetwork: () => ({
    network: "testnet",
    networkMismatch: false,
  }),
}));

import InitializeForm from "./InitializeForm";
import { api } from "../api";
import { signAndSubmitTransaction } from "../stellar";

const VALID_ADDRESS_A = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWNA";

function setup() {
  render(
    <InitializeForm
      contractId="CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
      walletAddress={VALID_ADDRESS_A}
      onSuccess={vi.fn()}
    />,
  );
}

describe("InitializeForm validation summary", () => {
  it("shows a ready-to-deploy state once all fields are valid and shares sum to 100%", () => {
    setup();

    fireEvent.change(screen.getByLabelText("Collaborator 1 wallet address"), {
      target: { value: VALID_ADDRESS_A },
    });
    fireEvent.change(screen.getByLabelText("Collaborator 1 percentage"), {
      target: { value: "100" },
    });

    expect(screen.getByTestId("validation-summary-status")).toHaveTextContent(
      "Ready to deploy",
    );
  });

  it("lists an issue for a missing address and an invalid percentage", () => {
    setup();

    fireEvent.change(screen.getByLabelText("Collaborator 1 percentage"), {
      target: { value: "150" },
    });

    const status = screen.getByTestId("validation-summary-status");
    expect(status).toHaveTextContent(/issue/);
    expect(screen.getByText(/wallet address is required/i)).toBeInTheDocument();
    expect(
      screen.getAllByText(/Percentage must be between 0 and 100/i).length,
    ).toBeGreaterThan(0);
  });

  it("lists a share-total issue when percentages do not sum to 100%", () => {
    setup();

    fireEvent.change(screen.getByLabelText("Collaborator 1 wallet address"), {
      target: { value: VALID_ADDRESS_A },
    });
    fireEvent.change(screen.getByLabelText("Collaborator 1 percentage"), {
      target: { value: "40" },
    });

    expect(
      screen.getByText(/Percentages must sum to 100%/i),
    ).toBeInTheDocument();
  });

  it("flags duplicate addresses across rows", () => {
    setup();
    fireEvent.click(screen.getByText("+ Add collaborator"));

    fireEvent.change(screen.getByLabelText("Collaborator 1 wallet address"), {
      target: { value: VALID_ADDRESS_A },
    });
    fireEvent.change(screen.getByLabelText("Collaborator 1 percentage"), {
      target: { value: "50" },
    });
    fireEvent.change(screen.getByLabelText("Collaborator 2 wallet address"), {
      target: { value: VALID_ADDRESS_A },
    });
    fireEvent.change(screen.getByLabelText("Collaborator 2 percentage"), {
      target: { value: "50" },
    });

    expect(screen.getByText(/duplicate address/i)).toBeInTheDocument();
  });

  it("moves focus to the offending field when an issue is clicked", () => {
    setup();
    fireEvent.change(screen.getByLabelText("Collaborator 1 percentage"), {
      target: { value: "150" },
    });

    fireEvent.click(screen.getByText(/wallet address is required/i));

    expect(screen.getByLabelText("Collaborator 1 wallet address")).toHaveFocus();
  });

  it("updates the summary in real time as fields change", () => {
    setup();

    expect(screen.getByTestId("validation-summary-status")).toHaveTextContent(
      /issue/,
    );

    fireEvent.change(screen.getByLabelText("Collaborator 1 wallet address"), {
      target: { value: VALID_ADDRESS_A },
    });
    fireEvent.change(screen.getByLabelText("Collaborator 1 percentage"), {
      target: { value: "100" },
    });

    expect(screen.getByTestId("validation-summary-status")).toHaveTextContent(
      "Ready to deploy",
    );

    fireEvent.change(screen.getByLabelText("Collaborator 1 percentage"), {
      target: { value: "50" },
    });

    expect(screen.getByTestId("validation-summary-status")).toHaveTextContent(
      /issue/,
    );
  });

  it("gives the summary an accessible live region so assistive tech announces changes", () => {
    setup();

    const summary = screen.getByTestId("validation-summary");
    expect(summary).toHaveAttribute("aria-live", "polite");
    expect(summary).toHaveAttribute("role", "region");
  });
});

// ─── Form reset after successful submission (#1525) ───────────────────────────

const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function setupWithMocks() {
  const onSuccess = vi.fn();
  render(
    <InitializeForm
      contractId={CONTRACT_ID}
      walletAddress={VALID_ADDRESS_A}
      onSuccess={onSuccess}
    />,
  );
  return { onSuccess };
}

/** Fill the single collaborator row with valid data. */
function fillCollaboratorRow(address = VALID_ADDRESS_A, percentage = "100") {
  fireEvent.change(screen.getByLabelText("Collaborator 1 wallet address"), {
    target: { value: address },
  });
  fireEvent.change(screen.getByLabelText("Collaborator 1 percentage"), {
    target: { value: percentage },
  });
}

describe("InitializeForm reset after successful submission (#1525)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();

    // Phase 1: commit — returns an XDR that Freighter signs.
    (api.initializeCommit as unknown as MockInstance).mockResolvedValue({
      xdr: "AAAAAQAAAA==",
    });
    // Phase 2: reveal — returns the second XDR.
    (api.initializeReveal as unknown as MockInstance).mockResolvedValue({
      xdr: "AAAAAQAAAB==",
    });
    // Freighter signs and returns a tx hash for both phases.
    (signAndSubmitTransaction as unknown as MockInstance).mockResolvedValue(
      "txhash_abc",
    );
    // Confirmation endpoint succeeds.
    (api.confirmTransaction as unknown as MockInstance).mockResolvedValue({
      success: true,
    });
  });

  it("resets all collaborator fields to empty after the full two-phase initialization", async () => {
    setupWithMocks();
    fillCollaboratorRow();

    // Trigger phase 1 (commit).
    await act(async () => {
      fireEvent.click(screen.getByText("Initialize contract"));
    });

    // After commit the button label changes to Reveal.
    await waitFor(() =>
      expect(screen.getByText("Reveal initialization")).toBeInTheDocument(),
    );

    // Trigger phase 2 (reveal).
    await act(async () => {
      fireEvent.click(screen.getByText("Reveal initialization"));
    });

    // After reveal the form must be empty.
    await waitFor(() => {
      expect(
        screen.getByLabelText("Collaborator 1 wallet address"),
      ).toHaveValue("");
      expect(
        screen.getByLabelText("Collaborator 1 percentage"),
      ).toHaveValue(null); // number input with no value
    });
  });

  it("resets to exactly one empty collaborator row after success", async () => {
    setupWithMocks();

    // Add a second collaborator row.
    fireEvent.click(screen.getByText("+ Add collaborator"));
    fillCollaboratorRow(VALID_ADDRESS_A, "50");

    const VALID_ADDRESS_B =
      "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
    fireEvent.change(screen.getByLabelText("Collaborator 2 wallet address"), {
      target: { value: VALID_ADDRESS_B },
    });
    fireEvent.change(screen.getByLabelText("Collaborator 2 percentage"), {
      target: { value: "50" },
    });

    // Commit phase.
    await act(async () => {
      fireEvent.click(screen.getByText("Initialize contract"));
    });
    await waitFor(() =>
      expect(screen.getByText("Reveal initialization")).toBeInTheDocument(),
    );

    // Reveal phase.
    await act(async () => {
      fireEvent.click(screen.getByText("Reveal initialization"));
    });

    await waitFor(() => {
      // Only one row should exist.
      expect(
        screen.queryByLabelText("Collaborator 2 wallet address"),
      ).not.toBeInTheDocument();
      expect(
        screen.getByLabelText("Collaborator 1 wallet address"),
      ).toHaveValue("");
    });
  });

  it("fires onSuccess after the reveal phase resets the form", async () => {
    const { onSuccess } = setupWithMocks();
    fillCollaboratorRow();

    // Commit.
    await act(async () => {
      fireEvent.click(screen.getByText("Initialize contract"));
    });
    await waitFor(() =>
      expect(screen.getByText("Reveal initialization")).toBeInTheDocument(),
    );

    // Reveal.
    await act(async () => {
      fireEvent.click(screen.getByText("Reveal initialization"));
    });

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
  });

  it("clears the saved draft from localStorage on success", async () => {
    setupWithMocks();

    // Seed a draft so we can verify it gets cleared.
    localStorage.setItem(
      "srs_royalty_draft",
      JSON.stringify({
        collaborators: [{ address: VALID_ADDRESS_A, basisPoints: "100" }],
        savedAt: new Date().toISOString(),
      }),
    );

    fillCollaboratorRow();

    // Commit.
    await act(async () => {
      fireEvent.click(screen.getByText("Initialize contract"));
    });
    await waitFor(() =>
      expect(screen.getByText("Reveal initialization")).toBeInTheDocument(),
    );

    // Reveal.
    await act(async () => {
      fireEvent.click(screen.getByText("Reveal initialization"));
    });

    await waitFor(() =>
      expect(
        screen.getByLabelText("Collaborator 1 wallet address"),
      ).toHaveValue(""),
    );

    expect(localStorage.getItem("srs_royalty_draft")).toBeNull();
  });

  it("does not reset the form when only the commit phase completes", async () => {
    setupWithMocks();
    fillCollaboratorRow();

    // Only commit — do not reveal.
    await act(async () => {
      fireEvent.click(screen.getByText("Initialize contract"));
    });

    await waitFor(() =>
      expect(screen.getByText("Reveal initialization")).toBeInTheDocument(),
    );

    // Address field must still hold its value (commit did not reset the form).
    expect(
      screen.getByLabelText("Collaborator 1 wallet address"),
    ).toHaveValue(VALID_ADDRESS_A);
  });

  it("can be used again immediately after a successful initialization", async () => {
    setupWithMocks();
    fillCollaboratorRow();

    // Full two-phase flow.
    await act(async () => {
      fireEvent.click(screen.getByText("Initialize contract"));
    });
    await waitFor(() =>
      expect(screen.getByText("Reveal initialization")).toBeInTheDocument(),
    );
    await act(async () => {
      fireEvent.click(screen.getByText("Reveal initialization"));
    });

    // After reset, fill the form again — it should be usable without errors.
    await waitFor(() =>
      expect(
        screen.getByLabelText("Collaborator 1 wallet address"),
      ).toHaveValue(""),
    );

    fillCollaboratorRow();

    expect(screen.getByTestId("validation-summary-status")).toHaveTextContent(
      "Ready to deploy",
    );
  });
});
