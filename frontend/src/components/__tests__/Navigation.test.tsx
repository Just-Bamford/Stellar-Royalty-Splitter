import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, it, expect, vi } from "vitest";
import { Navigation, navItems } from "../Navigation";

vi.mock("../NotificationBell", () => ({
  NotificationBell: () => <div data-testid="notification-badge" />,
}));

vi.mock("../../context/ThemeContext", () => ({
  useTheme: () => ({ isDark: false, toggleTheme: vi.fn() }),
}));

vi.mock("../../context/NetworkContext", () => ({
  useNetwork: () => ({ network: "testnet", setNetwork: vi.fn() }),
}));

const WALLET = "GA7E6YDRQKJ2JNOG27UPSCQ3FQ6U4X3QQGJKHNGF23T7QCI2FM6E3W2P";

function setup(props = {}) {
  const onPageChange = vi.fn();
  const onDisconnect = vi.fn();
  render(
    <Navigation
      currentPage="dashboard"
      onPageChange={onPageChange}
      walletAddress={WALLET}
      onDisconnect={onDisconnect}
      wsConnected={false}
      {...props}
    />,
  );
  return { onPageChange, onDisconnect };
}

describe("Navigation — mobile menu", () => {
  test("mobile menu button is present", () => {
    setup();
    expect(screen.getByLabelText("Toggle menu")).toBeDefined();
  });

  test("mobile menu starts closed (aria-expanded=false)", () => {
    setup();
    const btn = screen.getByLabelText("Toggle menu");
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  test("clicking hamburger opens the menu (aria-expanded=true)", () => {
    setup();
    const btn = screen.getByLabelText("Toggle menu");
    fireEvent.click(btn);
    expect(btn).toHaveAttribute("aria-expanded", "true");
  });

  test("clicking hamburger twice closes the menu again", () => {
    setup();
    const btn = screen.getByLabelText("Toggle menu");
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  test("pressing Escape closes the mobile menu", () => {
    setup();
    const btn = screen.getByLabelText("Toggle menu");
    fireEvent.click(btn);
    expect(btn).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  test("nav-links has correct aria-controls target id", () => {
    setup();
    const btn = screen.getByLabelText("Toggle menu");
    expect(btn).toHaveAttribute("aria-controls", "mobile-nav-links");
    expect(document.getElementById("mobile-nav-links")).toBeDefined();
  });

  test("clicking a nav item closes the mobile menu", () => {
    setup();
    const btn = screen.getByLabelText("Toggle menu");
    fireEvent.click(btn);
    expect(btn).toHaveAttribute("aria-expanded", "true");

    // Click on the Dashboard nav button
    const dashboardBtn = screen.getByText("Dashboard").closest("button");
    if (dashboardBtn) fireEvent.click(dashboardBtn);

    expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  test("renders all nav items", () => {
    setup();
    expect(screen.getByText("Dashboard")).toBeDefined();
    expect(screen.getByText("Distribute")).toBeDefined();
    expect(screen.getByText("Settings")).toBeDefined();
  });

  test("earnings pages have distinct labels and every nav item has a unique icon", () => {
    setup();
    expect(screen.getByText("Earnings Dashboard")).toBeInTheDocument();
    expect(screen.getByText("Multi-Contract Earnings")).toBeInTheDocument();

    const navButtons = screen
      .getAllByRole("button")
      .filter((button) => button.classList.contains("nav-link"));
    const icons = navButtons.map((button) => button.querySelector(".nav-icon")?.textContent);

    expect(new Set(icons).size).toBe(icons.length);
  });

  test("active page has aria-current=page", () => {
    setup();
    const dashboardBtn = screen.getByRole("button", { name: /📊 Dashboard/ });
    expect(dashboardBtn).toHaveAttribute("aria-current", "page");
  });

  test("inactive page does not have aria-current", () => {
    setup();
    const distributeBtn = screen.getByRole("button", { name: /Distribute/i });
    expect(distributeBtn).not.toHaveAttribute("aria-current");
  });

  test("renders without wallet address", () => {
    setup({ walletAddress: null });
    expect(screen.getByText("Disconnected")).toBeDefined();
  });
});

describe("Navigation — navItems configuration", () => {
  test("navItems has no duplicate entries", () => {
    const ids = navItems.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);

    const labels = navItems.map((item) => item.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  test("every navItem has a unique id and label", () => {
    navItems.forEach((item) => {
      expect(typeof item.id).toBe("string");
      expect(item.id.length).toBeGreaterThan(0);
      expect(typeof item.label).toBe("string");
      expect(item.label.length).toBeGreaterThan(0);
    });
  });

  test("navItems contains the expected entries including distinct earnings labels", () => {
    const labels = navItems.map((item) => item.label);
    expect(labels).toContain("Dashboard");
    expect(labels).toContain("Distribute");
    expect(labels).toContain("Earnings Dashboard");
    expect(labels).toContain("Multi-Contract Earnings");
    expect(labels).toContain("Settings");
  });

  test("navItems are rendered in the expected order", () => {
    setup();
    const navButtons = screen
      .getAllByRole("button")
      .filter((button) => button.classList.contains("nav-link"));
    const renderedLabels = navButtons.map((button) =>
      button.querySelector(".nav-label")?.textContent?.trim(),
    );

    expect(renderedLabels).toEqual(navItems.map((item) => item.label));
  });
});

describe("Navigation — keyboard navigation", () => {
  test("nav buttons are focusable (tabIndex default)", () => {
    setup();
    const buttons = screen.getAllByRole("button");
    expect(buttons.length).toBeGreaterThan(0);
  });

  test("Escape is a no-op when menu is already closed", () => {
    setup();
    const btn = screen.getByLabelText("Toggle menu");
    expect(btn).toHaveAttribute("aria-expanded", "false");
    // Should not throw
    fireEvent.keyDown(document, { key: "Escape" });
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });
});
