/*
 * Arc (uiarc.dev) Tree View. MIT, (c) 2026 Elia Kuratli.
 * Kept: the flat list of visible rows with tree semantics (level, position, set size), the roving tab stop and the
 * whole keyboard map (arrows, Home, End, Enter, Space), rows that open and close by height on a spring so nothing
 * snaps, the children that fade in one after another under the branch that opened, the branch hairline, the chevron
 * on its own spring, and the reduced-motion path.
 * Changed: it sits on the page, not in a bordered panel. File and folder icons are gone (the rows here are days and
 * commits, not files), and with them the per-extension colours. A row can carry a quiet figure at its right end.
 * Nothing is "selected" in a log, so the gliding selection fill is not taken; hover and focus still mark the row.
 */
import { ChevronRight } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./tree-view.module.css";

export interface TreeNode {
  id: string;
  label: string;
  /** A quiet figure at the right end of the row. */
  meta?: ReactNode;
  children?: TreeNode[];
}

export interface TreeViewProps {
  nodes: TreeNode[];
  defaultExpandedIds?: string[];
  expandedIds?: string[];
  onExpandedChange?: (expandedIds: string[]) => void;
  "aria-label": string;
}

type VisibleNode = { node: TreeNode; depth: number; parentId?: string; position: number; setSize: number };

/** A row is 32px plus the 2px gap above it; both collapse together, so nothing snaps when a row leaves. */
const rowHeight = 34;
const still = { duration: 0 } as const;
const fadeIn = { duration: motionTokens.duration.fast, ease: [...motionTokens.ease.enter] } as const;
const fadeOut = { duration: motionTokens.duration.instant, ease: [...motionTokens.ease.standard] } as const;

function flatten(nodes: TreeNode[], expanded: ReadonlySet<string>, depth = 1, parentId?: string): VisibleNode[] {
  return nodes.flatMap((node, index) => [{ node, depth, parentId, position: index + 1, setSize: nodes.length }, ...(node.children && expanded.has(node.id) ? flatten(node.children, expanded, depth + 1, node.id) : [])]);
}

export function TreeView({ nodes, defaultExpandedIds = [], expandedIds, onExpandedChange, "aria-label": ariaLabel }: TreeViewProps) {
  const reduced = useReducedMotion() ?? false;
  const [internalExpanded, setInternalExpanded] = useState(() => new Set(defaultExpandedIds));
  const [focusedId, setFocusedId] = useState<string | null>(nodes[0]?.id ?? null);
  /** The branch that opened last; its new children fade in one after another, then everything else stays still. */
  const [openedId, setOpenedId] = useState<string | null>(null);
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const expanded = expandedIds ? new Set(expandedIds) : internalExpanded;
  const visible = flatten(nodes, expanded);
  const focusableId = visible.some(({ node }) => node.id === focusedId) ? focusedId : (visible[0]?.node.id ?? null);
  const openedIndex = visible.findIndex(({ node }) => node.id === openedId);

  function setExpanded(next: Set<string>) {
    if (!expandedIds) setInternalExpanded(next);
    onExpandedChange?.([...next]);
  }

  function toggle(node: TreeNode) {
    if (!node.children?.length) return;
    const next = new Set(expanded);
    if (next.has(node.id)) next.delete(node.id);
    else {
      next.add(node.id);
      setOpenedId(node.id);
    }
    setExpanded(next);
  }

  function focus(id: string | undefined) {
    if (id === undefined) return;
    setFocusedId(id);
    const row = refs.current.get(id);
    if (row) row.focus();
    else requestAnimationFrame(() => refs.current.get(id)?.focus());
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, item: VisibleNode, index: number) {
    const { node } = item;
    const move = (to: number) => {
      event.preventDefault();
      focus(visible[to]?.node.id);
    };
    if (event.key === "ArrowDown") return move(Math.min(index + 1, visible.length - 1));
    if (event.key === "ArrowUp") return move(Math.max(index - 1, 0));
    if (event.key === "Home") return move(0);
    if (event.key === "End") return move(visible.length - 1);
    if (event.key === "ArrowRight" && node.children?.length) {
      event.preventDefault();
      if (!expanded.has(node.id)) toggle(node);
      else if (visible[index + 1]?.parentId === node.id) focus(visible[index + 1]?.node.id);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (node.children?.length && expanded.has(node.id)) toggle(node);
      else if (item.parentId) focus(item.parentId);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle(node);
    }
  }

  return (
    <div className={styles.tree} role="tree" aria-label={ariaLabel}>
      <AnimatePresence initial={false} mode="sync">
        {visible.map((item, index) => {
          const hasChildren = Boolean(item.node.children?.length);
          const isExpanded = hasChildren && expanded.has(item.node.id);
          // Only rows that mount use this delay: the space opens in one motion and the new children follow in order.
          const delay = openedIndex >= 0 && index > openedIndex ? Math.min(index - openedIndex - 1, 7) * motionTokens.stagger.item : 0;
          return (
            <motion.div
              key={item.node.id}
              className={styles.row}
              layout={reduced ? false : "position"}
              initial={reduced ? false : { height: 0, opacity: 0, x: -6, overflow: "hidden" }}
              animate={{ height: rowHeight, opacity: 1, x: 0, pointerEvents: "auto", transitionEnd: { overflow: "visible" }, transition: reduced ? still : { height: motionTokens.spring.smooth, opacity: { ...fadeIn, delay }, x: { ...motionTokens.spring.smooth, delay } } }}
              exit={reduced ? { opacity: 0, transition: still } : { height: 0, opacity: 0, x: -4, overflow: "hidden", pointerEvents: "none", transition: { height: motionTokens.spring.smooth, opacity: fadeOut, x: fadeOut } }}
              transition={reduced ? still : { layout: motionTokens.spring.smooth }}
            >
              <button
                ref={(element) => {
                  if (element) refs.current.set(item.node.id, element);
                  else refs.current.delete(item.node.id);
                }}
                type="button"
                className={styles.item}
                role="treeitem"
                aria-level={item.depth}
                aria-posinset={item.position}
                aria-setsize={item.setSize}
                aria-expanded={hasChildren ? isExpanded : undefined}
                data-leaf={hasChildren ? undefined : ""}
                tabIndex={focusableId === item.node.id ? 0 : -1}
                style={{ "--tree-depth": item.depth } as CSSProperties}
                onFocus={() => setFocusedId(item.node.id)}
                onKeyDown={(event) => onKeyDown(event, item, index)}
                onClick={() => {
                  setFocusedId(item.node.id);
                  toggle(item.node);
                }}
              >
                {item.depth > 1 && (
                  <motion.span aria-hidden="true" className={styles.branch} initial={reduced ? false : { opacity: 0, scaleY: 0 }} animate={{ opacity: 1, scaleY: 1 }} transition={reduced ? still : { duration: motionTokens.duration.standard, ease: [...motionTokens.ease.enter], delay }} />
                )}
                <motion.span className={styles.disclosure} aria-hidden="true" initial={false} animate={{ rotate: isExpanded ? 90 : 0 }} transition={reduced ? still : motionTokens.spring.snappy}>
                  {hasChildren ? <ChevronRight size={14} /> : null}
                </motion.span>
                <span className={styles.label} title={hasChildren ? undefined : item.node.label}>
                  {item.node.label}
                </span>
                {item.node.meta !== undefined && <span className={styles.meta}>{item.node.meta}</span>}
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
