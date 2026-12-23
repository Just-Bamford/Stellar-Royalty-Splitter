/**
 * Tests for loading skeleton dimensions (#1670).
 *
 * jsdom has no layout engine, so these pin the contract that prevents
 * layout shift in a real browser: every placeholder box carries the
 * exact fixed width/height of the content it replaces (derived from
 * the loaded components' CSS, see SKELETON_DIMENSIONS), table
 * skeletons reserve a header row plus body rows at the real row
 * heights across the full width, and composite skeletons reuse the
 * loaded layout's own classes/grid so tracks and gaps are identical.
 * The CLS budget itself is measured in e2e/performance.spec.ts.
 */

import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import {
  DashboardSkeleton,
  EarningsHistorySkeleton,
  ListSkeleton,
  SKELETON_DIMENSIONS,
  Skeleton,
  TableSkeleton,
} from "./Skeleton";

describe("Skeleton (#1670)", () => {
  it("reserves its exact box and cannot be shrunk by a flex parent", () => {
    const { container } = render(<Skeleton width="200px" height="40px" />);
    const bar = container.querySelector(".skeleton-loader") as HTMLElement;
    expect(bar.style.width).toBe("200px");
    expect(bar.style.height).toBe("40px");
    expect(bar.style.flexShrink).toBe("0");
    expect(bar.style.maxWidth).toBe("100%");
    expect(bar).toHaveAttribute("aria-hidden", "true");
  });

  it("caps oversized widths at the container instead of overflowing", () => {
    const { container } = render(<Skeleton width="min(560px, 100%)" height="20px" />);
    const bar = container.querySelector(".skeleton-loader") as HTMLElement;
    expect(bar.style.width).toBe("min(560px, 100%)");
    expect(bar.style.maxWidth).toBe("100%");
  });
});

describe("TableSkeleton (#1670)", () => {
  it("reserves a header row plus body rows at the real table row heights", () => {
    const { container } = render(
      <TableSkeleton rows={5} columns={6} label="Loading transactions…" />,
    );
    const header = container.querySelector(".table-skeleton-header") as HTMLElement;
    const rows = container.querySelectorAll(".table-skeleton-row");
    expect(header).toBeTruthy();
    expect(header.style.height).toBe(`${SKELETON_DIMENSIONS.tableHeaderHeight}px`);
    expect(rows).toHaveLength(5);
    rows.forEach((row) => {
      expect((row as HTMLElement).style.height).toBe(
        `${SKELETON_DIMENSIONS.tableRowHeight}px`,
      );
    });
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
  });

  it("spans the full width with equal grid columns (no flex overflow)", () => {
    const { container } = render(<TableSkeleton rows={2} columns={6} />);
    const row = container.querySelector(".table-skeleton-row") as HTMLElement;
    // 6 equal tracks: the old 40% + 20%*(n-1) flex sizing summed to
    // 140% here and flex-shrink resized every cell.
    expect(row.style.gridTemplateColumns).toBe("repeat(6, minmax(0, 1fr))");
    expect(row.children).toHaveLength(6);
  });

  it("honours caller row heights for tables with their own cell padding", () => {
    const { container } = render(
      <TableSkeleton rows={5} columns={6} headerHeight={48} rowHeight={48} />,
    );
    expect(
      (container.querySelector(".table-skeleton-header") as HTMLElement).style.height,
    ).toBe("48px");
    expect(
      (container.querySelector(".table-skeleton-row") as HTMLElement).style.height,
    ).toBe("48px");
  });
});

describe("ListSkeleton (#1670)", () => {
  it("gives every item the same fixed height", () => {
    const { container } = render(<ListSkeleton items={5} />);
    const items = container.querySelectorAll(".list-skeleton-item");
    expect(items).toHaveLength(5);
    items.forEach((item) => {
      expect((item as HTMLElement).style.height).toBe("78px");
    });
  });
});

describe("DashboardSkeleton (#1670)", () => {
  it("mirrors the loaded dashboard: 4 chart cards, 4 KPI cards, 6-column table", () => {
    const { container } = render(<DashboardSkeleton />);
    expect(container.querySelectorAll(".chart-card-skeleton")).toHaveLength(4);
    expect(container.querySelectorAll(".kpi-card-skeleton")).toHaveLength(4);
    // Reuses the loaded layout classes so grid/gap/padding are identical.
    expect(container.querySelector(".charts-grid")).toBeTruthy();
    expect(container.querySelector(".kpi-cards")).toBeTruthy();
    expect(container.querySelector(".performance-table-section")).toBeTruthy();
    const table = container.querySelector(".table-skeleton") as HTMLElement;
    expect(table).toHaveAttribute("data-skeleton-columns", "6");
    // Chart bodies reserve the real 280px chart height.
    const chartBodies = Array.from(
      container.querySelectorAll(".chart-card-skeleton .skeleton-loader"),
    ).filter((el) => (el as HTMLElement).style.height === "280px");
    expect(chartBodies).toHaveLength(4);
  });
});

describe("EarningsHistorySkeleton (#1670)", () => {
  it("mirrors the loaded component: 3 summary cards plus the chart panel", () => {
    const { container } = render(<EarningsHistorySkeleton />);
    const cards = container.querySelectorAll(".summary-card-skeleton");
    expect(cards).toHaveLength(3);
    cards.forEach((card) => {
      expect((card as HTMLElement).style.height).toBe(
        `${SKELETON_DIMENSIONS.summaryCardHeight}px`,
      );
    });
    const panel = Array.from(container.querySelectorAll(".skeleton-loader")).find(
      (el) => (el as HTMLElement).style.height === "306px",
    );
    expect(panel).toBeTruthy();
  });
});
