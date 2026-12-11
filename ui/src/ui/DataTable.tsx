import type { ReactNode } from "react";

import { Button } from "./Button";
import { cx } from "./cx";
import { Skeleton } from "./Skeleton";

export type Column<Row> = { key: string; header: ReactNode; cell: (row: Row) => ReactNode; numeric?: boolean; /** Takes the leftover width and truncates. */ grow?: boolean };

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
};

const SKELETON_ROWS = 6;

/** Ruled 44 px rows. Rows are focusable and Enter opens one. */
export function DataTable<Row>({ label, columns, rows, rowKey, loading, error, onRetry, empty, selectedKey, onRowClick, toolbar, compact, rowClassName }: Props<Row>) {
  const span = columns.length;

  return (
    <div className="table-block">
      {toolbar && (
        <div className="table-toolbar">
          <div className="table-toolbar-main">{toolbar}</div>
        </div>
      )}
      <div className="table-wrap">
        <table className={cx("data-table", compact && "compact")} aria-label={label}>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.key} className={cx(column.numeric && "num")}>
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading &&
              Array.from({ length: SKELETON_ROWS }, (_, row) => (
                <tr key={row} aria-hidden="true">
                  <td colSpan={span}>
                    <Skeleton height={16} />
                  </td>
                </tr>
              ))}
            {!loading && error && (
              <tr>
                <td colSpan={span} className="table-note">
                  <span className="error">{error}</span>
                  {onRetry && (
                    <Button size="sm" onClick={onRetry}>
                      Retry
                    </Button>
                  )}
                </td>
              </tr>
            )}
            {!loading && !error && rows?.length === 0 && (
              <tr>
                <td colSpan={span} className="table-note">
                  {empty}
                </td>
              </tr>
            )}
            {!loading &&
              rows?.map((row) => {
                const key = rowKey(row);
                return (
                  <tr
                    key={key}
                    className={rowClassName?.(row)}
                    tabIndex={onRowClick ? 0 : undefined}
                    aria-selected={onRowClick ? key === selectedKey : undefined}
                    onClick={() => onRowClick?.(row)}
                    onKeyDown={(event) => {
                      if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                        event.preventDefault();
                        onRowClick?.(row);
                      }
                    }}
                  >
                    {columns.map((column) => (
                      <td key={column.key} className={cx(column.numeric && "num", column.grow && "grow")}>
                        {column.grow ? <div className="truncate">{column.cell(row)}</div> : column.cell(row)}
                      </td>
                    ))}
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
