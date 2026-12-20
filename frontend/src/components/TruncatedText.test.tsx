import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { TruncatedText } from "./TruncatedText";
import { middleEllipsis, isMiddleTruncated } from "../utils/truncate";

const ADDRESS = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";

function setViewport(matchesCompact: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: matchesCompact,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("middleEllipsis (#1611)", () => {
  it("keeps head and tail with an ellipsis", () => {
    expect(middleEllipsis(ADDRESS, 6, 4)).toBe("GAAZI4…CCWN");
    expect(isMiddleTruncated(ADDRESS, 6, 4)).toBe(true);
  });

  it("leaves short values untouched", () => {
    expect(middleEllipsis("GABC", 6, 4)).toBe("GABC");
    expect(middleEllipsis("12345678901", 6, 4)).toBe("12345678901"); // would not save space
    expect(isMiddleTruncated("GABC")).toBe(false);
  });

  it("handles empty input", () => {
    expect(middleEllipsis(undefined)).toBe("");
    expect(middleEllipsis(null)).toBe("");
  });
});

describe("TruncatedText middle mode", () => {
  it("shows a visible ellipsis and exposes the full value", () => {
    setViewport(false);
    render(<TruncatedText text={ADDRESS} mode="middle" head={8} tail={6} data-testid="addr" />);
    const el = screen.getByTestId("addr");
    expect(el.getAttribute("data-truncated")).toBe("true");
    expect(el.textContent).toContain("GAAZI4TC…KOCCWN");
    // Full value for assistive tech and in the tooltip.
    expect(screen.getByRole("tooltip", { hidden: true }).textContent).toBe(ADDRESS);
    expect(el.querySelector(".truncated-text__sr")?.textContent).toBe(ADDRESS);
    // The shortened text is hidden from screen readers to avoid reading it twice.
    expect(el.querySelector(".truncated-text__value")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("opens the tooltip on hover, focus and tap, and closes on Escape", () => {
    setViewport(false);
    render(<TruncatedText text={ADDRESS} mode="middle" data-testid="addr" />);
    const el = screen.getByTestId("addr");
    const tip = screen.getByRole("tooltip", { hidden: true });
    expect(el.getAttribute("tabindex")).toBe("0");

    fireEvent.mouseEnter(el);
    expect(tip.className).toContain("--open");
    fireEvent.mouseLeave(el);
    expect(tip.className).not.toContain("--open");

    fireEvent.focus(el);
    expect(tip.className).toContain("--open");
    fireEvent.keyDown(el, { key: "Escape" });
    expect(tip.className).not.toContain("--open");

    fireEvent.click(el);
    expect(tip.className).toContain("--open");
  });

  it("truncates more on small screens", () => {
    setViewport(true);
    render(<TruncatedText text={ADDRESS} mode="middle" head={10} tail={6} data-testid="addr" />);
    expect(screen.getByTestId("addr").querySelector(".truncated-text__value")?.textContent).toBe("GAAZ…CCWN");
  });

  it("honours explicit compact sizes", () => {
    setViewport(true);
    render(<TruncatedText text={ADDRESS} mode="middle" compactHead={2} compactTail={2} data-testid="addr" />);
    expect(screen.getByTestId("addr").querySelector(".truncated-text__value")?.textContent).toBe("GA…WN");
  });

  it("is not focusable and uses a native title inside other controls", () => {
    setViewport(false);
    render(
      <button type="button">
        <TruncatedText text={ADDRESS} mode="middle" interactive={false} data-testid="addr" />
      </button>
    );
    const el = screen.getByTestId("addr");
    expect(el.getAttribute("tabindex")).toBeNull();
    expect(el.getAttribute("title")).toBe(ADDRESS);
    expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();
  });

  it("renders short values plainly", () => {
    setViewport(false);
    render(<TruncatedText text="GABC" mode="middle" data-testid="addr" />);
    const el = screen.getByTestId("addr");
    expect(el.getAttribute("data-truncated")).toBe("false");
    expect(el.getAttribute("tabindex")).toBeNull();
    expect(el.textContent).toBe("GABC");
  });

  it("renders a fallback for missing values", () => {
    render(<TruncatedText text={null} mode="middle" />);
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("prefixes the label for context", () => {
    setViewport(false);
    render(<TruncatedText text={ADDRESS} mode="middle" label="Wallet" />);
    expect(screen.getByRole("tooltip", { hidden: true }).textContent).toBe(`Wallet: ${ADDRESS}`);
  });
});

describe("TruncatedText end mode", () => {
  function mockOverflow(scrollWidth: number, clientWidth: number) {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(scrollWidth);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(clientWidth);
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses CSS ellipsis and adds a tooltip only when the text overflows", () => {
    mockOverflow(400, 100);
    const long = "Distribution failed: insufficient balance in royalty pool for contract";
    render(<TruncatedText text={long} maxWidth="10rem" data-testid="msg" />);
    const el = screen.getByTestId("msg");
    const value = el.querySelector(".truncated-text__value--end") as HTMLElement;
    expect(value).toBeTruthy();
    expect(value.style.maxWidth).toBe("10rem");
    expect(el.getAttribute("data-truncated")).toBe("true");
    const tip = screen.getByRole("tooltip", { hidden: true });
    expect(tip.textContent).toBe(long);
    expect(el.getAttribute("aria-describedby")).toBe(tip.id);
  });

  it("stays plain when the text fits", () => {
    mockOverflow(80, 100);
    render(<TruncatedText text="Short" data-testid="msg" />);
    const el = screen.getByTestId("msg");
    expect(el.getAttribute("data-truncated")).toBe("false");
    expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();
  });
});

describe("TruncatedText styles", () => {
  it("declares the ellipsis rules", async () => {
    const css = (await import("./TruncatedText.css?raw")).default as string;
    expect(css).toMatch(/text-overflow:\s*ellipsis/);
    expect(css).toMatch(/overflow:\s*hidden/);
    expect(css).toMatch(/white-space:\s*nowrap/);
  });
});
