import { useRef, useState, type ReactNode } from "react";

import { SortableTable, type SortState, type TableColumn } from "../kit/arc/SortableTable";
import { Button } from "./Button";
import { cx } from "./cx";
import { Skeleton } from "./Skeleton";
import { useEdgeFade } from "./useEdgeFade";

/**
 * `grow` takes the leftover width and truncates. `sort` says what the column sorts by and makes its heading a
 * button; a numeric column sorts largest first on the first press. `label` names the column when `header` is not text.
 */
export type Column<Row> = TableColumn<Row>;

type Props<Row> = {
  label: string;
  columns: Column<Row>[];
  rows: Row[] | undefined;
  rowKey: (row: Row) => string;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** One sentence, and optionally the one thing to do. */
  empty: ReactNode;
  selectedKey?: string | null;
  onRowClick?: (row: Row) => void;
  toolbar?: ReactNode;
  /** 36 px rows instead of 44. */
  compact?: boolean;
  rowClassName?: (row: Row) => string | undefined;
  /** The sort in force when the table first shows. */
  defaultSort?: SortState;
  /** Show this many rows, in the order in force, with "Show all" under them. */
  first?: number;
};

const SKELETON_ROWS = 6;

/** Ruled rows that can be sorted by a column (Arc's sortable table is the engine). Rows are focusable and Enter opens one. */
export function DataTable<Row>({ label, columns, rows, rowKey, loading, error, onRetry, empty, selectedKey, onRowClick, toolbar, compact, rowClassName, defaultSort, first }: Props<Row>) {
  const [all, setAll] = useState(false);
  const block = useRef<HTMLDivElement>(null);
  useEdgeFade(block, ".table-wrap");
  const total = rows?.length ?? 0;
  const note = loading ? (
    <span className="table-loading" aria-hidden="true">
      {Array.from({ length: SKELETON_ROWS }, (_, row) => (
        <Skeleton key={row} height={16} />
      ))}
    </span>
  ) : error ? (
    <>
      <span className="error">{error}</span>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
    </>
  ) : total === 0 && rows ? (
    empty
  ) : undefined;

  return (
    <div ref={block} className="table-block">
      {toolbar && (
        <div className="table-toolbar">
          <div className="table-toolbar-main">{toolbar}</div>
        </div>
      )}
      <SortableTable
        className={cx("table-wrap", compact && "compact")}
        label={label}
        columns={columns}
        rows={rows ?? []}
        rowKey={rowKey}
        defaultSort={defaultSort}
        limit={first !== undefined && !all ? first : undefined}
        note={note}
        noteClassName={loading ? "table-note table-note-loading" : "table-note"}
        selectedKey={selectedKey}
        onRowClick={onRowClick}
        rowClassName={rowClassName}
      />
      {first !== undefined && !all && !note && total > first && (
        <div className="table-more">
          <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
            Show all {total}
          </Button>
        </div>
      )}
    </div>
  );
}
