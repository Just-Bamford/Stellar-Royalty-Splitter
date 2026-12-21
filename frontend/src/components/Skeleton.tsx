import "./Skeleton.css";

/**
 * Fixed skeleton dimensions (#1670).
 *
 * Every value below is derived from the loaded content's own CSS so the
 * placeholder occupies exactly the box the real content will occupy and
 * swapping skeleton -> content cannot shift surrounding layout (CLS).
 * Body line-height is 1.6 (modern-styles.css), so a text line is
 * font-size * 1.6 unless the component sets its own line-height.
 *
 * - tableHeader/tableRow: global table in index.css — th padding
 *   0.4rem*2 + 0.85rem*1.6 line + 1px border ≈ 36px; td padding
 *   0.5rem*2 + 0.85rem*1.6 + 1px ≈ 39px. Tables with their own cell
 *   padding pass headerHeight/rowHeight explicitly (see callers).
 * - chartBody: Charts/* default height={280}.
 * - summaryCard: EarningsHistoryChart .summary-card — padding
 *   0.9rem*2 + label 0.85rem*1.6 + gap 0.35rem + value 1rem*1.6
 *   + 2px border ≈ 84px.
 * - earningsChartPanel: .earnings-chart-panel min-height 280px
 *   + padding 0.75rem*2 + 2px border = 306px.
 * - sectionHeading: Dashboard .section-heading 1.25rem*1.6 = 2rem.
 * - kpiLabel/kpiValue: Dashboard .kpi-label 0.8rem*1.6 ≈ 1.28rem;
 *   .kpi-value --dash-kpi (max 1.875rem) * line-height 1.15.
 */
export const SKELETON_DIMENSIONS = {
  tableHeaderHeight: 36,
  tableRowHeight: 39,
  chartBodyHeight: 280,
  summaryCardHeight: 84,
  earningsChartPanelHeight: 306,
  sectionHeadingHeight: "2rem",
  kpiLabelHeight: "1.28rem",
  kpiValueHeight: "calc(var(--dash-kpi, 1.875rem) * 1.15)",
} as const;

interface SkeletonProps {
  width?: string | number;
  height?: string | number;
  circle?: boolean;
  className?: string;
}

export const Skeleton: React.FC<SkeletonProps> = ({
  width,
  height,
  circle,
  className = "",
}) => {
  const style: React.CSSProperties = {
    width,
    height,
    // Never let a flex/grid parent shrink or stretch the reserved box:
    // the whole point is that this box is the content's box.
    flexShrink: 0,
    maxWidth: "100%",
    boxSizing: "border-box",
    borderRadius: circle ? "50%" : "8px",
  };

  return (
    <div
      className={`skeleton-loader ${className}`}
      style={style}
      aria-hidden="true"
      data-skeleton="true"
    />
  );
};

interface TableSkeletonProps {
  /** Number of placeholder body rows to render. */
  rows?: number;
  /** Number of placeholder columns per row — must match the real table. */
  columns?: number;
  /** Accessible label announced to screen readers while loading. */
  label?: string;
  /** Fixed header-row height in px, matching the real <thead> row. */
  headerHeight?: number;
  /** Fixed body-row height in px, matching a real <tbody> row. */
  rowHeight?: number;
}

/**
 * Placeholder for tabular data that mirrors the eventual table exactly:
 * one header row plus `rows` body rows, each at the real row height,
 * laid out as equal grid columns spanning the full table width.
 * (The previous flex rows sized cells 40% + 20%*(n-1), which overflowed
 * for >4 columns and let flex-shrink resize every cell.)
 */
export const TableSkeleton: React.FC<TableSkeletonProps> = ({
  rows = 5,
  columns = 3,
  label = "Loading…",
  headerHeight = SKELETON_DIMENSIONS.tableHeaderHeight,
  rowHeight = SKELETON_DIMENSIONS.tableRowHeight,
}) => {
  const gridStyle: React.CSSProperties = {
    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
  };
  return (
    <div
      className="table-skeleton"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
      data-skeleton-rows={rows}
      data-skeleton-columns={columns}
    >
      <div
        className="table-skeleton-header"
        style={{ ...gridStyle, height: headerHeight }}
        aria-hidden="true"
      >
        {Array.from({ length: columns }, (_, colIndex) => (
          <Skeleton key={colIndex} width="60%" height="0.75rem" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, rowIndex) => (
        <div
          key={rowIndex}
          className="table-skeleton-row"
          style={{ ...gridStyle, height: rowHeight }}
          aria-hidden="true"
        >
          {Array.from({ length: columns }, (_, colIndex) => (
            <Skeleton
              key={colIndex}
              width={colIndex === 0 ? "80%" : "60%"}
              height="0.85rem"
            />
          ))}
        </div>
      ))}
    </div>
  );
};

interface ListSkeletonProps {
  /** Number of placeholder list items to render. */
  items?: number;
  /** Accessible label announced to screen readers while loading. */
  label?: string;
  /** Fixed height in px of one loaded list item, padding included. */
  itemHeight?: number;
}

/**
 * Placeholder for list-style data. Each item is a fixed-height box
 * (two text lines: 1rem*1.6 + 0.5rem gap + 0.85rem*1.6, plus
 * 0.75rem vertical padding ≈ 78px by default) so the list neither
 * grows nor shrinks when the real items replace it.
 */
export const ListSkeleton: React.FC<ListSkeletonProps> = ({
  items = 5,
  label = "Loading…",
  itemHeight = 78,
}) => {
  return (
    <div
      className="list-skeleton"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
    >
      {Array.from({ length: items }, (_, i) => (
        <div
          key={i}
          className="list-skeleton-item"
          style={{ height: itemHeight }}
          aria-hidden="true"
        >
          <Skeleton width="70%" height="1.6rem" className="mb-2" />
          <Skeleton width="40%" height="1.36rem" />
        </div>
      ))}
    </div>
  );
};

/**
 * Dashboard placeholder mirroring Dashboard.tsx's loaded order:
 * Analytics Visualizations (heading + 4 chart cards), then Portfolio
 * Overview (heading + 4 KPI cards + contract-performance table).
 * It reuses the loaded content's own layout classes (.charts-grid,
 * .chart-card, .kpi-cards, .kpi-card, .performance-table-section) so
 * grid tracks, gaps, padding and borders are identical by construction;
 * only the inner lines are skeleton bars at the real text heights.
 * Dashboard table rows: th 0.65rem*2 + 0.75rem*1.6 ≈ 40px,
 * td 0.75rem*2 + 0.9rem*1.6 ≈ 47px (Dashboard.css .stats-table).
 */
export const DashboardSkeleton = () => {
  return (
    <div
      className="dashboard-skeleton"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label="Loading dashboard…"
    >
      <div className="dashboard-section">
        <Skeleton
          width="min(320px, 70%)"
          height={SKELETON_DIMENSIONS.sectionHeadingHeight}
        />
        <div className="charts-grid">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="chart-card chart-card-skeleton">
              <div className="chart-card-header">
                <div>
                  <Skeleton width="160px" height="1.4rem" />
                  <Skeleton width="220px" height="1.2rem" className="mt-1" />
                </div>
              </div>
              <Skeleton
                width="100%"
                height={SKELETON_DIMENSIONS.chartBodyHeight}
              />
            </div>
          ))}
        </div>
      </div>

      <div className="dashboard-section">
        <Skeleton
          width="min(260px, 60%)"
          height={SKELETON_DIMENSIONS.sectionHeadingHeight}
        />
        <div className="kpi-cards">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="kpi-card kpi-card-skeleton">
              <Skeleton width="60%" height={SKELETON_DIMENSIONS.kpiLabelHeight} />
              <Skeleton width="80%" height={SKELETON_DIMENSIONS.kpiValueHeight} />
            </div>
          ))}
        </div>
        <div className="performance-table-section">
          <Skeleton
            width="min(240px, 60%)"
            height={SKELETON_DIMENSIONS.sectionHeadingHeight}
            className="mb-4"
          />
          <TableSkeleton
            rows={5}
            columns={6}
            headerHeight={40}
            rowHeight={47}
            label="Loading contract performance…"
          />
        </div>
      </div>
    </div>
  );
};

/**
 * EarningsHistoryChart placeholder: 3 summary cards (same
 * .earnings-summary grid / .summary-card box as the loaded content)
 * plus the chart panel at its fixed 306px height. This replaces the
 * previous reuse of DashboardSkeleton, whose 4 KPI cards + 2 charts
 * bore no relation to this component's 3 summary cards + 1 chart.
 */
export const EarningsHistorySkeleton = () => {
  return (
    <div
      className="earnings-history-skeleton"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label="Loading earnings history…"
    >
      <section className="earnings-summary">
        {[1, 2, 3].map((i) => (
          <div
            key={i}
            className="summary-card summary-card-skeleton"
            style={{ height: SKELETON_DIMENSIONS.summaryCardHeight }}
          >
            <Skeleton width="60%" height="1.36rem" />
            <Skeleton width="80%" height="1.6rem" />
          </div>
        ))}
      </section>
      <Skeleton
        width="100%"
        height={SKELETON_DIMENSIONS.earningsChartPanelHeight}
      />
    </div>
  );
};
