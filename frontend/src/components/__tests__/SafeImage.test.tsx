/**
 * Image load failures show a fallback instead of a broken image (#1631).
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SafeImage, withRetryParam } from "../SafeImage";
import { clearErrorLogs, getErrorLogs } from "../../lib/error-logger";

const AVATAR = "https://cdn.example.com/avatar.png";

beforeEach(() => {
  clearErrorLogs();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

function failLoad() {
  fireEvent.error(screen.getByRole("img"));
}

describe("SafeImage", () => {
  test("renders the image while it loads normally", () => {
    render(<SafeImage src={AVATAR} alt="Aria's avatar" />);
    const img = screen.getByRole("img", { name: "Aria's avatar" });
    expect(img.tagName).toBe("IMG");
    expect(img).toHaveAttribute("src", AVATAR);
  });

  test("replaces a failed image with a gray placeholder showing the alt text", () => {
    render(<SafeImage src={AVATAR} alt="Aria's avatar" />);
    failLoad();
    expect(document.querySelector("img")).toBeNull();
    const placeholder = screen.getByTestId("safe-image-placeholder");
    expect(placeholder).toHaveAttribute("role", "img");
    expect(placeholder).toHaveAccessibleName("Aria's avatar");
    expect(placeholder).toHaveTextContent("Aria's avatar");
  });

  test("uses the given fallback instead of the default placeholder", () => {
    render(<SafeImage src={AVATAR} alt="Aria" fallback={<div data-testid="initials">AR</div>} />);
    failLoad();
    expect(screen.getByTestId("initials")).toHaveTextContent("AR");
    expect(screen.queryByTestId("safe-image-placeholder")).toBeNull();
  });

  test("shows the placeholder straight away when there is no source", () => {
    render(<SafeImage src={null} alt="No avatar" />);
    expect(screen.getByTestId("safe-image-placeholder")).toHaveTextContent("No avatar");
  });

  test("logs the failure for debugging and monitoring", () => {
    render(<SafeImage src={AVATAR} alt="Aria's avatar" critical />);
    failLoad();
    expect(console.error).toHaveBeenCalledWith("[ErrorBoundary]", "Image failed to load: Aria's avatar");
    const [log] = getErrorLogs();
    expect(log.message).toBe("Image failed to load: Aria's avatar");
    expect(log.metadata).toMatchObject({ source: "image", src: AVATAR, critical: true, level: "feature" });
  });

  test("critical images show an error message", () => {
    render(<SafeImage src={AVATAR} alt="profile picture" critical />);
    failLoad();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load profile picture.");
  });

  test("non-critical images fail quietly", () => {
    render(<SafeImage src={AVATAR} alt="decoration" />);
    failLoad();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("retry reloads the image, bypassing the cache", () => {
    render(<SafeImage src={AVATAR} alt="Aria" />);
    failLoad();
    fireEvent.click(screen.getByRole("button", { name: "Retry loading Aria" }));
    expect(screen.getByRole("img", { name: "Aria" })).toHaveAttribute("src", `${AVATAR}?retry=1`);
  });

  test("retry can be turned off", () => {
    render(<SafeImage src={AVATAR} alt="Aria" retryable={false} />);
    failLoad();
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("a new source starts fresh", () => {
    const { rerender } = render(<SafeImage src={AVATAR} alt="Aria" />);
    failLoad();
    rerender(<SafeImage src="https://cdn.example.com/other.png" alt="Aria" />);
    expect(screen.getByRole("img", { name: "Aria" }).tagName).toBe("IMG");
  });
});

describe("withRetryParam", () => {
  test("adds a retry parameter after the first attempt", () => {
    expect(withRetryParam(AVATAR, 0)).toBe(AVATAR);
    expect(withRetryParam(AVATAR, 2)).toBe(`${AVATAR}?retry=2`);
    expect(withRetryParam("https://x.test/a.svg?seed=1#f", 1)).toBe("https://x.test/a.svg?seed=1&retry=1#f");
    expect(withRetryParam("data:image/png;base64,AAAA", 3)).toBe("data:image/png;base64,AAAA");
  });
});
