/**
 * Error boundary messages, recovery actions and logging (#1613).
 */
import { render, screen, fireEvent } from "@testing-library/react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { ErrorBoundary } from "../ErrorBoundary";
import { FeatureErrorBoundary } from "../FeatureErrorBoundary";
import { DevErrorTrigger } from "../DevErrorTrigger";
import { logErrorSafely } from "../../lib/error-logger";

vi.mock("../../lib/error-logger", () => ({ logErrorSafely: vi.fn() }));

function Boom(): JSX.Element {
  throw new Error("TypeError: cannot read properties of undefined (reading 'x')");
}

describe("error boundary recovery (#1613)", () => {
  const original = window.location;
  let reload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    reload = vi.fn();
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, reload, search: "" } });
    vi.mocked(logErrorSafely).mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, "location", { configurable: true, value: original });
  });

  it("app-level fallback is friendly, announced, and does not show the raw error", () => {
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Something went wrong");
    expect(alert).not.toHaveTextContent("cannot read properties");
    fireEvent.click(screen.getByRole("button", { name: "Reload the page" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("page-level fallback says something went wrong and offers a page refresh", () => {
    render(
      <FeatureErrorBoundary featureName="Dashboard">
        <Boom />
      </FeatureErrorBoundary>,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/Something went wrong while showing Dashboard/);
    expect(alert).not.toHaveTextContent("cannot read properties");
    fireEvent.click(screen.getByRole("button", { name: "Reload the page" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("feature-level default fallback also offers a page refresh", () => {
    render(
      <ErrorBoundary level="feature">
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByText("Something went wrong in this part of the app.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload the page" })).toBeInTheDocument();
  });

  it("logs the caught error with its level and component stack", () => {
    render(
      <FeatureErrorBoundary featureName="Dashboard">
        <Boom />
      </FeatureErrorBoundary>,
    );
    expect(logErrorSafely).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ level: "feature", componentStack: expect.any(String), errorId: expect.stringMatching(/^err_/) }),
    );
  });

  it("keeps the rest of the app usable when one page fails", () => {
    render(
      <div>
        <nav>Main navigation</nav>
        <FeatureErrorBoundary featureName="Dashboard">
          <Boom />
        </FeatureErrorBoundary>
      </div>,
    );
    expect(screen.getByText("Main navigation")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});

describe("DevErrorTrigger (#1613)", () => {
  const original = window.location;
  afterEach(() => Object.defineProperty(window, "location", { configurable: true, value: original }));

  it("renders nothing without the query parameter", () => {
    const { container } = render(<DevErrorTrigger scope="app" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("throws for its own scope only, so the matching boundary catches it", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, search: "?simulate-error=feature" } });
    render(
      <FeatureErrorBoundary featureName="Dashboard">
        <DevErrorTrigger scope="app" />
        <DevErrorTrigger scope="feature" />
      </FeatureErrorBoundary>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Feature Unavailable");
    vi.restoreAllMocks();
  });
});
