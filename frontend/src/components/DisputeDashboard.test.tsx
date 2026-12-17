import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { DisputeDashboard } from "./DisputeDashboard";

const mockUseWebSocket = jest.fn();

jest.mock("../hooks/useWebSocket", () => ({
  useWebSocket: (...args: unknown[]) => mockUseWebSocket(...args),
}));

describe("DisputeDashboard", () => {
  beforeEach(() => {
    mockUseWebSocket.mockClear();
  });

  it("renders the dashboard KPIs and dispute groups", () => {
    render(<DisputeDashboard />);

    expect(screen.getByText("Dispute dashboard")).toBeInTheDocument();
    expect(screen.getByText("Open disputes")).toBeInTheDocument();
    expect(screen.getByText("Avg. resolution")).toBeInTheDocument();
    expect(screen.getAllByText("Clawed back").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Open").length).toBeGreaterThan(0);
  });

  it("opens a dispute detail panel and lets an admin resolve it", () => {
    render(<DisputeDashboard />);

    fireEvent.click(screen.getByText("Payout mismatch for September cycle"));

    expect(screen.getByText("Admin response")).toBeInTheDocument();
    const resolveButton = screen.getByRole("button", { name: "Resolve" });
    expect(resolveButton).toBeInTheDocument();

    fireEvent.click(resolveButton);

    expect(screen.queryByRole("button", { name: "Resolve" })).not.toBeInTheDocument();
  });

  it("closes the WebSocket subscription when the user disconnects without using a fallback address", () => {
    const { rerender } = render(
      <DisputeDashboard walletAddress="GUSERADDRESS000000000000000000000000000000000000000000" />
    );

    const connectedCall = mockUseWebSocket.mock.calls.at(-1);
    expect(connectedCall).toBeDefined();
    expect(connectedCall?.[0]).toContain("GUSERADDRESS000000000000000000000000000000000000000000");
    expect(connectedCall?.[1]).toMatchObject({ enabled: true });

    mockUseWebSocket.mockClear();

    rerender(<DisputeDashboard walletAddress={null} />);

    const disconnectedCall = mockUseWebSocket.mock.calls.at(-1);
    expect(disconnectedCall).toBeDefined();
    expect(disconnectedCall?.[1]).toMatchObject({ enabled: false });

    const allCalls = mockUseWebSocket.mock.calls;
    for (const call of allCalls) {
      const url = String(call[0] ?? "");
      expect(url).not.toMatch(/G0{10,}/);
      expect(url).not.toContain("G000000000000000000000000000000000000000000000000000000000");
    }
  });

  it("re-subscribes to the new address when the wallet address changes", () => {
    const firstAddress = "GFIRSTADDRESS000000000000000000000000000000000000000000";
    const secondAddress = "GSECONDADDRESS00000000000000000000000000000000000000000";

    const { rerender } = render(<DisputeDashboard walletAddress={firstAddress} />);

    const firstCall = mockUseWebSocket.mock.calls.at(-1);
    expect(firstCall?.[0]).toContain(firstAddress);
    expect(firstCall?.[1]).toMatchObject({ enabled: true });

    mockUseWebSocket.mockClear();

    rerender(<DisputeDashboard walletAddress={secondAddress} />);

    const secondCall = mockUseWebSocket.mock.calls.at(-1);
    expect(secondCall?.[0]).toContain(secondAddress);
    expect(secondCall?.[0]).not.toContain(firstAddress);
    expect(secondCall?.[1]).toMatchObject({ enabled: true });
  });
});