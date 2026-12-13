/*
 * Arc (uiarc.dev) Sortable Data Table. MIT, (c) 2026 Elia Kuratli.
 * Kept: the sort (numbers by value, text with a numeric collator, empty values last in both directions, ties in
 * their first order), the header button with an arrow that fades in where a column becomes sorted and flips on a
 * spring, the hint arrow under the pointer, the arrow leading on right-aligned columns so the label stays over the
 * digits, column widths measured once and held so a sort never reflows them, the still tint under the sorted
 * column, rows that glide to their new places over opaque cells, arrows, Home and End between the header buttons,
 * `aria-sort`, the spoken "Sorted by …", and reduced motion.
 * Changed: it wears ui.css's `.data-table` skin (ruled rows, no box); a column says how it sorts with a function of
 * the row, and a column without one is a plain heading; a numeric column sorts largest first on the first press;
 * a row can be opened (click, Enter, Space) and one row marked as the open one; the body can be replaced by a
 * note (loading, error, empty); rows glide only up to sixty of them, above that they swap; cells are opaque only
 * when a column sorts. Not taken: the checkbox selection with its count line, and the phone layout that folds rows
 * into two lines (the table scrolls sideways, as it did).
 */
import { ArrowUp } from "lucide-react";
import { animate, motion, useMotionValue, useReducedMotion, type Transition } from "motion/react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./sortable-table.module.css";

export type SortDirection = "asc" | "desc";
export type SortState = { key: string; direction: SortDirection };
export type SortValue = string | number | Date | null | undefined;

export type TableColumn<Row> = {
  key: string;
  header: ReactNode;
  /** The heading in words, when `header` is not a string. */
  label?: string;
  cell: (row: Row) => ReactNode;
  /** Right-aligned with tabular numerals. */
  numeric?: boolean;
  /** Takes the leftover width and truncates. */
  grow?: boolean;
  /** What the column sorts by. Without it the heading is not a button. */
  sort?: (row: Row) => SortValue;
};

export type SortableTableProps<Row> = {
  label: string;
  columns: TableColumn<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  /** Sort applied on the first render. */
  defaultSort?: SortState;
  onSortChange?: (sort: SortState) => void;
  /** Show this many rows after sorting; the caller offers the rest. */
  limit?: number;
  /** Stands in for the rows: a loading line, an error, the empty sentence. */
  note?: ReactNode;
  noteClassName?: string;
  selectedKey?: string | null;
  onRowClick?: (row: Row) => void;
  rowClassName?: (row: Row) => string | undefined;
  className?: string;
};

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const isEmpty = (value: unknown) => value == null || value === "";
const comparable = (value: SortValue) => (value instanceof Date ? value.getTime() : value);
const blur = (px: number) => `blur(${px}px)`;
const enter: Transition = { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter] };
const instant: Transition = { duration: motionTokens.duration.instant };
/** Above this many rows a sort swaps them in place: a hundred rows crossing the page is noise, not motion. */
const GLIDE_UP_TO = 60;

/** The arrow fades in where a column becomes sorted and flips on a spring when the direction changes. */
function SortGlyph({ active, descending, reduced }: { active: boolean; descending: boolean; reduced: boolean }) {
  const rotate = useMotionValue(descending ? 180 : 0);
  const seen = useRef({ active, hiddenAt: -Infinity });
  useLayoutEffect(() => {
    const state = seen.current;
    if (active) {
      // Turn only while the arrow is visible; a freshly shown arrow starts pointing the right way.
      const visible = state.active || performance.now() - state.hiddenAt < 160;
      if (visible && !reduced) animate(rotate, descending ? 180 : 0, motionTokens.spring.snappy);
      else rotate.jump(descending ? 180 : 0);
    } else if (state.active) state.hiddenAt = performance.now();
    state.active = active;
  }, [active, descending, reduced, rotate]);
  const transition: Transition = reduced ? instant : active ? { opacity: enter, filter: enter, scale: motionTokens.spring.snappy } : { duration: motionTokens.duration.instant, ease: [...motionTokens.ease.standard] };
  return (
    <span className={styles.sortIcon} aria-hidden="true">
      <ArrowUp className={styles.sortHint} size={14} strokeWidth={1.75} />
      <motion.span className={styles.sortArrow} style={{ rotate }} initial={false} animate={active ? { opacity: 1, scale: 1, filter: blur(0) } : { opacity: 0, scale: 0.6, filter: blur(motionTokens.blur.subtle) }} transition={transition}>
        <ArrowUp size={14} strokeWidth={1.75} />
      </motion.span>
    </span>
  );
}

export function SortableTable<Row>({ label, columns, rows, rowKey, defaultSort, onSortChange, limit, note, noteClassName, selectedKey, onRowClick, rowClassName, className }: SortableTableProps<Row>) {
  const reduced = useReducedMotion() ?? false;
  const tableRef = useRef<HTMLTableElement>(null);
  const [sort, setSort] = useState<SortState | null>(defaultSort ?? null);
  const [announcement, setAnnouncement] = useState("");
  const sortable = columns.some((column) => column.sort);
  const nameOf = (column: TableColumn<Row>) => column.label ?? (typeof column.header === "string" ? column.header : column.key);

  const sortedRows = useMemo(() => {
    const by = sort ? columns.find((column) => column.key === sort.key)?.sort : undefined;
    if (!sort || !by) return rows;
    return rows
      .map((row, index) => ({ row, index, value: comparable(by(row)) }))
      .sort((a, b) => {
        // Empty values stay at the bottom in both directions.
        if (isEmpty(a.value) || isEmpty(b.value)) return isEmpty(a.value) === isEmpty(b.value) ? a.index - b.index : isEmpty(a.value) ? 1 : -1;
        const result = typeof a.value === "number" && typeof b.value === "number" ? a.value - b.value : collator.compare(String(a.value), String(b.value));
        return (sort.direction === "asc" ? result : -result) || a.index - b.index;
      })
      .map((entry) => entry.row);
    // The columns' sort functions are read at sort time; their identity changes on every render of the caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sort]);
  const shownRows = limit === undefined ? sortedRows : sortedRows.slice(0, limit);
  const keys = shownRows.map(rowKey);
  const order = keys.join("\u0000");
  const glide = !reduced && shownRows.length <= GLIDE_UP_TO;

  // Measure the natural column widths at the first sort, then hold them with a fixed layout so nothing reflows while rows move.
  const signature = [...columns.map((column) => column.key), rows.length, limit].join("\u0000");
  const [locked, setLocked] = useState<{ signature: string; widths: Record<string, number> } | null>(null);
  const widths = locked?.signature === signature ? locked.widths : null;
  function lockWidths() {
    const table = tableRef.current;
    if (!table || widths) return;
    const total = table.getBoundingClientRect().width;
    if (!total) return;
    const next: Record<string, number> = {};
    table.querySelectorAll<HTMLElement>("thead th[data-key]").forEach((cell) => {
      next[cell.dataset.key ?? ""] = (cell.getBoundingClientRect().width / total) * 100;
    });
    setLocked({ signature, widths: next });
  }
  // A resized table is measured again at its next sort.
  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table || !widths || typeof ResizeObserver === "undefined") return;
    let first = true;
    const observer = new ResizeObserver(() => {
      if (first) first = false;
      else setLocked(null);
    });
    observer.observe(table.parentElement ?? table);
    return () => observer.disconnect();
  }, [widths]);

  // A still tint under the sorted column fills the gaps that open while rows pass each other.
  const [band, setBand] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const table = tableRef.current;
    const key = sort?.key;
    const update = () => {
      const cell = key ? table?.querySelector<HTMLElement>(`thead th[data-key="${CSS.escape(key)}"]`) : null;
      setBand((current) => (!cell ? null : current?.left === cell.offsetLeft && current.width === cell.offsetWidth ? current : { left: cell.offsetLeft, width: cell.offsetWidth }));
    };
    update();
    if (!table || !key || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(table);
    return () => observer.disconnect();
  }, [sort?.key, widths, order]);

  function sortBy(column: TableColumn<Row>) {
    lockWidths();
    const first: SortDirection = column.numeric ? "desc" : "asc";
    const next: SortState = { key: column.key, direction: sort?.key === column.key ? (sort.direction === "asc" ? "desc" : "asc") : first };
    setSort(next);
    onSortChange?.(next);
    setAnnouncement(`Sorted by ${nameOf(column)}, ${next.direction === "asc" ? "ascending" : "descending"}`);
  }

  /** Arrows walk the header buttons. */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (target.dataset.nav !== "head") return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-nav="head"]')];
    const index = items.indexOf(target);
    const next = { ArrowRight: items[index + 1], ArrowLeft: items[index - 1], Home: items[0], End: items[items.length - 1] }[event.key];
    if (!next) return;
    event.preventDefault();
    next.focus();
  }

  return (
    <div className={[styles.scroller, className].filter(Boolean).join(" ")} onKeyDown={onKeyDown}>
      {band && !note ? <span className={styles.band} style={{ left: band.left, width: band.width }} aria-hidden="true" /> : null}
      <table ref={tableRef} className={`data-table ${styles.table}`} aria-label={label} data-fixed={widths ? "" : undefined} data-sortable={sortable || undefined}>
        {widths && (
          <colgroup>
            {columns.map((column) => (
              <col key={column.key} style={{ width: `${widths[column.key]}%` }} />
            ))}
          </colgroup>
        )}
        <thead>
          <tr>
            {columns.map((column) => {
              const active = sort?.key === column.key && Boolean(column.sort);
              return (
                <th key={column.key} scope="col" className={column.numeric ? "num" : undefined} data-key={column.key} data-sorted={active || undefined} data-numeric={column.numeric || undefined} data-sortable={column.sort ? "" : undefined} aria-sort={!column.sort ? undefined : active && sort ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}>
                  {column.sort ? (
                    <button className={styles.sortButton} type="button" data-nav="head" onClick={() => sortBy(column)} aria-label={`Sort by ${nameOf(column)}${active && sort ? `, currently ${sort.direction === "asc" ? "ascending" : "descending"}` : ""}`}>
                      <span className={styles.sortInner}>
                        <span>{column.header}</span>
                        <SortGlyph active={active} descending={active && sort?.direction === "desc"} reduced={reduced} />
                      </span>
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {note ? (
            <tr>
              <td colSpan={columns.length} className={noteClassName}>
                {note}
              </td>
            </tr>
          ) : (
            shownRows.map((row, index) => {
              const key = keys[index]!;
              return (
                <motion.tr
                  key={key}
                  layout={glide ? "position" : false}
                  layoutDependency={order}
                  transition={motionTokens.spring.smooth}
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
                    <td key={column.key} className={[column.numeric && "num", column.grow && "grow"].filter(Boolean).join(" ") || undefined} data-sorted={(sort?.key === column.key && Boolean(column.sort)) || undefined}>
                      {column.grow ? <div className="truncate">{column.cell(row)}</div> : column.cell(row)}
                    </td>
                  ))}
                </motion.tr>
              );
            })
          )}
        </tbody>
      </table>
      <p className={styles.srOnly} role="status">
        {announcement}
      </p>
    </div>
  );
}
