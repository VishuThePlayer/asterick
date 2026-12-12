/*
 * BoardUI (boardui.com) dashboard sidebar, the piece its app shell stands on. MIT, (c) 2026 Mertcan Dundar Esmergul.
 * Kept: the two states that morph into each other. The panel's width animates while every label, count and key hint
 * sits in a `Collapsible` slot that shrinks, fades and blurs away (max-width, opacity, a 3 px blur, 300 ms), so the
 * icons stay pinned where they are and nothing jumps to the centre. A row is an icon and a slot for the label on the
 * left and a slot for the count on the right, and it becomes a square in the rail. The class strings are BoardUI's.
 * Changed: React Aria, Remix icons, its search field, team card and settings modal are not taken. Rows are router
 * links or buttons. The selected row is not a filled accent: it is the quiet highlight of Arc's Tabs (MIT, (c) 2026
 * Elia Kuratli), one shared layout element that glides from the row it leaves to the row it lands on, on Arc's morph
 * spring. In the rail a count becomes a dot on the icon, drawn with transitions.dev's notification badge. Colours,
 * the curve and the sizes are ours (a 32 px row, a 56 px rail).
 */
import type { LucideIcon } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";
import { NavLink, useLocation } from "react-router";

import { motionTokens } from "../arc/motion-tokens";
import "../transitions/transitions.css";

/** A label, count or key hint: it blurs, fades and shrinks away when the rail closes. The row itself stays put. */
export function Collapsible({ collapsed, children, className }: { collapsed: boolean; children: ReactNode; className?: string }) {
  return (
    <span
      className={`flex min-w-0 items-center overflow-hidden transition-[max-width,opacity,filter] duration-300 ease-out motion-reduce:transition-none ${collapsed ? "max-w-0 opacity-0 blur-[3px]" : "max-w-full opacity-100 blur-[0px]"} ${className ?? ""}`}
      aria-hidden={collapsed || undefined}
    >
      {children}
    </span>
  );
}

type RowProps = {
  icon?: LucideIcon;
  label: string;
  collapsed: boolean;
  /** A count or a key hint at the right edge. */
  trailing?: ReactNode;
  /** In the rail, where the count has no room: a dot on the icon. Amber when it is something that waits for him. */
  mark?: "attention" | "neutral" | null;
  /** Read out in place of the label, when the count belongs in the name. */
  name?: string;
  className?: string;
} & ({ to: string; end?: boolean; onClick?: undefined; keyshortcuts?: undefined } | { to?: undefined; end?: undefined; onClick: () => void; keyshortcuts?: string });

const ROW = "group relative flex h-8 flex-none items-center justify-between gap-2 rounded-sm px-2 text-base transition-[width,color] duration-300 ease-out motion-reduce:transition-none";
const IDLE = "text-ink-2 hover:text-ink";

function Inside({ icon: Icon, label, collapsed, trailing, mark, active }: Pick<RowProps, "icon" | "label" | "collapsed" | "trailing" | "mark"> & { active: boolean }) {
  const reduced = useReducedMotion();
  const { pathname } = useLocation();
  return (
    <>
      {active && <motion.span layoutId="rail-selection" layoutDependency={pathname} transition={reduced ? { duration: 0 } : motionTokens.spring.morph} className="absolute inset-0 -z-10 rounded-sm bg-hover" aria-hidden="true" />}
      <span className="flex min-w-0 items-center gap-2.5">
        {Icon && (
          <span className="relative flex size-4 flex-none">
            <Icon className={`size-4 transition-colors duration-150 group-hover:text-ink ${active ? "text-ink" : "text-ink-3"}`} aria-hidden="true" />
            <span className="t-badge rail-mark" data-open={collapsed && Boolean(mark)} data-tone={mark ?? undefined} aria-hidden="true">
              <span className="t-badge-dot" />
            </span>
          </span>
        )}
        <Collapsible collapsed={collapsed}>
          <span className="min-w-0 truncate">{label}</span>
        </Collapsible>
      </span>
      {trailing && (
        <Collapsible collapsed={collapsed} className="flex-none">
          {trailing}
        </Collapsible>
      )}
    </>
  );
}

/** One row of the sidebar: a link when it has `to`, a button when it has `onClick`. */
export function RailItem({ icon, label, collapsed, trailing, mark, name, className, to, end, onClick, keyshortcuts }: RowProps) {
  const width = collapsed ? "w-8" : "w-full";
  if (to === undefined) {
    return (
      <button type="button" className={`${ROW} ${IDLE} ${width} border-0 bg-transparent text-left ${className ?? ""}`} aria-label={name ?? label} aria-keyshortcuts={keyshortcuts} onClick={onClick}>
        <Inside icon={icon} label={label} collapsed={collapsed} trailing={trailing} mark={mark} active={false} />
      </button>
    );
  }
  return (
    <NavLink to={to} end={end} aria-label={name ?? label} className={({ isActive }) => `${ROW} ${width} ${isActive ? "text-ink" : IDLE} ${className ?? ""}`}>
      {({ isActive }) => <Inside icon={icon} label={label} collapsed={collapsed} trailing={trailing} mark={mark} active={isActive} />}
    </NavLink>
  );
}
