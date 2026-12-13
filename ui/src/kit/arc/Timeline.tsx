/*
 * Arc (uiarc.dev) Timeline. MIT, (c) 2026 Elia Kuratli.
 * Kept: the feed grouped by day under labels that stay pinned while their rows scroll, the count beside a day
 * rolling digit by digit, the marker that pops and the line that draws itself toward the next row the first time a
 * row is seen (rows seen together a beat apart), rows that open in place on a height spring with the content
 * settling in, a new row sliding in while the rest glide along, the time that rises when "9 min" becomes "10 min",
 * arrow keys, Home and End between rows, the live announcement of a new row, and the reduced-motion paths.
 * Changed: a marker is the state's own shape on the line, not a ringed node with an avatar; a row is whatever the
 * caller draws, usually one line; controls can sit at a row's end outside the button that opens it; the count beside
 * a day can be several figures; the order can run forward for things still to come, or stay as given for the steps
 * of one job; day groups and the time column can be left out, and the time can be the clock only; a row counts as new only when it is newer than everything already shown, so a filter or "Show
 * all" does not replay the entrance; the scrolling box with its feathered edge is gone, because the page scrolls.
 */
import { ChevronDown } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { Transition } from "motion/react";
import { createContext, useCallback, useContext, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { motionTokens } from "./motion-tokens";
import styles from "./timeline.module.css";

export interface TimelineEvent {
  id: string;
  /** When it happened or will happen, as an ISO string or epoch milliseconds. Null (no time is shown) only in the given order. */
  at: string | number | null;
  /** The state's shape, drawn on the line. */
  marker?: ReactNode;
  /** Always say the outcome in the row too, so it never rests on colour. */
  tone?: "neutral" | "danger" | "attention";
  /** The row itself. */
  content: ReactNode;
  /** Controls at the row's end. They are not part of the button that opens the row. */
  actions?: ReactNode;
  /** Revealed in place when the row is opened, and only built then. Rows without it are not interactive. */
  detail?: () => ReactNode;
  /** Read out when the row arrives after the first render. */
  announce?: string;
}

export interface TimelineTally {
  key: string;
  value: number;
  label: string;
}

export interface TimelineProps {
  events: TimelineEvent[];
  /** Reference time for relative labels and day groups, in epoch milliseconds. Pass a ticking clock to keep labels fresh. */
  now: number;
  /** Accessible name for the feed. */
  label: string;
  /** "newest" for what happened, "oldest" for what is still to come, "given" to keep the caller's order. */
  order?: "newest" | "oldest" | "given";
  /** Group rows under day labels. */
  days?: boolean;
  /** Each row's time at its end: "relative" turns to the clock after twelve hours or on another day. */
  time?: "relative" | "clock" | false;
  /** "region" makes the feed a landmark; a small list inside something else is a "group". */
  role?: "region" | "group";
  /** The figures beside a day label, from the ids of its rows. Without it: the number of rows. */
  tally?: (ids: string[]) => TimelineTally[];
  locale?: string;
  defaultExpanded?: string[];
  /** Heading level for the day labels. */
  headingLevel?: 3 | 4 | 5 | 6;
  className?: string;
}

type Row = TimelineEvent & { stamp: number; day: string };
type Group = { day: string; label: string; rows: Row[] };

const HOUR = 3_600_000;
const enter = [...motionTokens.ease.enter] as [number, number, number, number];
const standard = [...motionTokens.ease.standard] as [number, number, number, number];
/** Seconds between rows revealed together, so the line reads as drawing downward. */
const STEP = 0.09;

/** Rows reveal against the viewport, so they wait until they are seen. */
type Clock = { schedule: () => number; reduced: boolean; fresh: Set<string> };
const RevealClock = createContext<Clock | null>(null);

/** Text that changes in place: the new value rises in from a soft blur while the old one lifts away a little faster. */
function RiseText({ text, reduced, direction = 1 }: { text: string; reduced: boolean; direction?: number }) {
  return (
    <span className={styles.rise} aria-hidden="true">
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        <motion.span
          key={text}
          className={styles.riseLine}
          custom={direction}
          variants={{
            from: (dir: number) => (reduced ? { opacity: 0 } : { opacity: 0, y: `${0.3 * dir}em`, filter: `blur(${motionTokens.blur.soft}px)` }),
            to: { opacity: 1, y: "0em", filter: "blur(0px)" },
            gone: (dir: number) => (reduced ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: `${-0.3 * dir}em`, filter: `blur(${motionTokens.blur.subtle}px)`, transition: { duration: motionTokens.duration.fast, ease: standard } }),
          }}
          initial="from"
          animate="to"
          exit="gone"
          transition={{ duration: reduced ? motionTokens.duration.instant : motionTokens.duration.standard, ease: enter }}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** A day's count rolls digit by digit in the direction it moved. */
function RollingCount({ value, reduced }: { value: number; reduced: boolean }) {
  const [state, setState] = useState({ value, direction: 1 });
  if (state.value !== value) setState({ value, direction: value > state.value ? 1 : -1 });
  const chars = [...String(value)];
  return (
    <span className={styles.rolling} aria-hidden="true">
      {chars.map((char, index) => (
        <span key={chars.length - index} className={styles.place}>
          <RiseText text={char} reduced={reduced} direction={state.direction} />
        </span>
      ))}
    </span>
  );
}

const dayFormat = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" });
function dayKey(stamp: number) {
  const parts = dayFormat.formatToParts(new Date(stamp));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function relative(stamp: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - stamp) / 60_000));
  if (minutes < 1) return { short: "now", long: "just now" };
  if (minutes < 60) return { short: `${minutes} min`, long: `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago` };
  const hours = Math.floor(minutes / 60);
  return { short: `${hours} h`, long: `${hours} ${hours === 1 ? "hour" : "hours"} ago` };
}

/** A day's section. A new day opens from nothing and pushes the others along; it clips only while it grows. */
function DaySection({ id, fresh, reduced, children }: { id: string | undefined; fresh: boolean; reduced: boolean; children: ReactNode }) {
  const [entering, setEntering] = useState(fresh);
  return (
    <motion.section
      className={styles.group}
      aria-labelledby={id}
      data-entering={entering || undefined}
      initial={fresh ? { height: 0, opacity: 0 } : false}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0, transition: { duration: reduced ? motionTokens.duration.instant : motionTokens.duration.exit, ease: standard } }}
      transition={reduced ? { duration: 0.15 } : { height: motionTokens.spring.smooth, opacity: { duration: motionTokens.duration.standard, ease: enter } }}
      onAnimationComplete={() => setEntering(false)}
    >
      {children}
    </motion.section>
  );
}

type RowProps = { row: Row; last: boolean; expanded: boolean; onToggle: () => void; time: { label: string; full: string } | null; /** Keep the chevron's room on a row that does not open, so the times line up with the rows that do. */ gutter: boolean };

function TimelineRow({ row, last, expanded, onToggle, time, gutter }: RowProps) {
  const clock = useContext(RevealClock)!;
  const { reduced } = clock;
  const detailId = useId();
  // The row reveals once, the first time it is seen: its marker pops, then its line draws toward the next row.
  const [revealDelay, setRevealDelay] = useState<number | null>(null);
  const fresh = clock.fresh.has(row.id);
  const [entering, setEntering] = useState(fresh);
  const shown = revealDelay !== null;
  const delay = (revealDelay ?? 0) + (fresh ? 0.12 : 0);
  const pop: Transition = reduced ? { duration: 0, opacity: { duration: 0.15 } } : { ...motionTokens.spring.morph, visualDuration: 0.36, bounce: 0, delay, opacity: { duration: motionTokens.duration.fast, ease: enter, delay } };
  const draw: Transition = reduced ? { duration: 0 } : { ...motionTokens.spring.smooth, visualDuration: 0.34, delay: delay + 0.1 };
  const inner = (
    <>
      <span className={styles.text}>{row.content}</span>
      {time && (
        <time className={styles.time} dateTime={new Date(row.stamp).toISOString()} title={time.full}>
          <RiseText text={time.label} reduced={reduced} />
          <span className={styles.srOnly}>{time.full}</span>
        </time>
      )}
      {row.detail && (
        <motion.span className={styles.chevron} aria-hidden="true" initial={false} animate={{ rotate: expanded ? 180 : 0 }} transition={reduced ? { duration: 0 } : motionTokens.spring.snappy}>
          <ChevronDown size={16} strokeWidth={1.75} />
        </motion.span>
      )}
      {!row.detail && gutter && <span className={styles.chevron} aria-hidden="true" />}
    </>
  );

  return (
    <motion.li
      className={styles.item}
      data-entering={entering || undefined}
      data-open={expanded || undefined}
      initial={fresh ? { height: 0 } : false}
      animate={{ height: "auto" }}
      exit={{ height: 0, opacity: 0, transition: reduced ? { duration: 0.1 } : { height: { ...motionTokens.spring.smooth, visualDuration: 0.3 }, opacity: { duration: 0.12 } } }}
      transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
      onAnimationComplete={() => setEntering(false)}
      onViewportEnter={() => setRevealDelay((current) => current ?? clock.schedule())}
      viewport={{ once: true, amount: "some", margin: "0px 0px -16px 0px" }}
    >
      <motion.span className={styles.marker} data-tone={row.tone ?? "neutral"} aria-hidden="true" initial={{ scale: 0.4, opacity: 0 }} animate={shown ? { scale: 1, opacity: 1 } : undefined} transition={pop}>
        {row.marker}
      </motion.span>
      {!last && <motion.span className={styles.segment} aria-hidden="true" initial={{ scaleY: 0 }} animate={shown ? { scaleY: 1 } : undefined} transition={draw} />}
      <motion.div
        className={styles.content}
        initial={fresh ? (reduced ? { opacity: 0 } : { opacity: 0, y: -10, filter: `blur(${motionTokens.blur.soft}px)` }) : false}
        animate={{ opacity: 1, y: 0, filter: "blur(0px)", transitionEnd: { filter: "none" } }}
        transition={reduced ? { duration: 0.15 } : { y: motionTokens.spring.smooth, opacity: { duration: motionTokens.duration.standard, ease: enter, delay: 0.05 }, filter: { duration: motionTokens.duration.standard, ease: enter, delay: 0.05 } }}
      >
        <div className={styles.line}>
          {row.detail ? (
            <button type="button" className={styles.trigger} data-timeline-trigger="" aria-expanded={expanded} aria-controls={expanded ? detailId : undefined} onClick={onToggle}>
              {inner}
            </button>
          ) : (
            <div className={styles.trigger}>{inner}</div>
          )}
          {row.actions && <div className={styles.actions}>{row.actions}</div>}
        </div>
        <AnimatePresence initial={false}>
          {expanded && row.detail && (
            <motion.div
              key="detail"
              id={detailId}
              className={styles.detail}
              initial={{ height: 0 }}
              animate={{ height: "auto" }}
              exit={{ height: 0, transition: reduced ? { duration: 0 } : { ...motionTokens.spring.smooth, visualDuration: 0.28 } }}
              transition={reduced ? { duration: 0 } : motionTokens.spring.smooth}
            >
              <motion.div
                className={styles.detailInner}
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: -4, filter: `blur(${motionTokens.blur.soft}px)` }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)", transitionEnd: { filter: "none" } }}
                exit={{ opacity: 0, transition: { duration: motionTokens.duration.instant, ease: standard } }}
                transition={reduced ? { duration: 0.15 } : { duration: motionTokens.duration.standard, ease: enter, delay: 0.06 }}
              >
                {row.detail()}
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </motion.li>
  );
}

const stampOf = (event: TimelineEvent) => (event.at === null ? NaN : new Date(event.at).getTime());

export function Timeline({ events, now, label, order = "newest", days = true, time = "relative", role = "region", tally, locale, defaultExpanded = [], headingLevel = 3, className }: TimelineProps) {
  const reduced = useReducedMotion() ?? false;
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(() => new Set(defaultExpanded));

  // A row added after the first render is new when nothing shown before is as recent: it slides in, the rest glide
  // along, and it is announced. A row that only came back from behind a filter, or from "Show all", just appears.
  const ids = events.map((event) => event.id).join("|");
  const edge = (list: TimelineEvent[]) => list.reduce((most, event) => (order === "oldest" ? Math.min(most, stampOf(event)) : Math.max(most, stampOf(event))), order === "oldest" ? Infinity : -Infinity);
  const dayOf = (event: TimelineEvent) => (days ? dayKey(stampOf(event)) : "all");
  const [known, setKnown] = useState(() => ({ ids, set: new Set(events.map((event) => event.id)), edge: edge(events), fresh: new Set<string>(), freshDays: new Set<string>(), days: new Set(events.map(dayOf)), announcement: "" }));
  if (known.ids !== ids) {
    const added = events.filter((event) => !known.set.has(event.id) && (order === "given" || (order === "newest" ? stampOf(event) > known.edge : stampOf(event) < known.edge)));
    const addedDays = added.map(dayOf).filter((day) => !known.days.has(day));
    const said = added.map((event) => event.announce).filter(Boolean);
    setKnown({
      ids,
      set: new Set(events.map((event) => event.id)),
      edge: edge(events),
      fresh: new Set([...known.fresh, ...added.map((event) => event.id)]),
      freshDays: new Set([...known.freshDays, ...addedDays]),
      days: new Set(events.map(dayOf)),
      announcement: said.length ? `New: ${said.join(". ")}` : known.announcement,
    });
  }

  const groups = useMemo<Group[]>(() => {
    const today = dayKey(now);
    const near: Record<string, string> = { [today]: "Today", [dayKey(now - 24 * HOUR)]: "Yesterday", [dayKey(now + 24 * HOUR)]: "Tomorrow" };
    const heading = new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric" });
    const byDay = new Map<string, Row[]>();
    const stamped = events.map((event) => ({ ...event, stamp: stampOf(event) }));
    (order === "given" ? stamped : stamped.sort((a, b) => (order === "newest" ? b.stamp - a.stamp : a.stamp - b.stamp)))
      .forEach((event) => {
        const day = dayOf(event);
        byDay.set(day, [...(byDay.get(day) ?? []), { ...event, day }]);
      });
    return [...byDay].map(([day, rows]) => ({ day, rows, label: near[day] ?? (days ? heading.format(new Date(rows[0]!.stamp)) : "") }));
  }, [events, now, locale, order, days]);
  const formats = useMemo(
    () => ({
      clock: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }),
      full: new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    }),
    [locale],
  );

  // Rows that come into view together are spaced a beat apart, so the line reads as drawing down the feed.
  const nextReveal = useRef(0);
  const schedule = useCallback(() => {
    if (reduced) return 0;
    const current = performance.now() / 1000;
    const start = Math.min(Math.max(current, nextReveal.current), current + 0.45);
    nextReveal.current = start + STEP;
    return start - current;
  }, [reduced]);
  const clock = useMemo<Clock>(() => ({ schedule, reduced, fresh: known.fresh }), [schedule, reduced, known.fresh]);

  const opens = events.some((event) => event.detail);

  function toggle(row: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(row)) next.delete(row);
      else next.add(row);
      return next;
    });
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const triggers = [...(rootRef.current?.querySelectorAll<HTMLElement>("[data-timeline-trigger]") ?? [])];
    const index = triggers.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? triggers.length - 1 : Math.min(Math.max(index + (event.key === "ArrowDown" ? 1 : -1), 0), triggers.length - 1);
    triggers[next]?.focus();
  }

  return (
    <RevealClock.Provider value={clock}>
      <div ref={rootRef} className={[styles.root, className].filter(Boolean).join(" ")} role={role} aria-label={label} onKeyDown={onKeyDown}>
        {/* Presence starts enabled so markers keep their hidden first frame; rows and days present at mount opt out of entering themselves. */}
        <AnimatePresence>
          {groups.map((group) => {
            const figures = tally ? tally(group.rows.map((row) => row.id)) : [{ key: "all", value: group.rows.length, label: group.rows.length === 1 ? "row" : "rows" }];
            return (
              <DaySection key={group.day} id={days ? `${id}-${group.day}` : undefined} fresh={days && known.freshDays.has(group.day)} reduced={reduced}>
                {days && (
                  <div className={styles.day} role="heading" aria-level={headingLevel} id={`${id}-${group.day}`}>
                    <span>{group.label}</span>
                    <span className={styles.count} aria-hidden="true">
                      {figures
                        .filter((figure) => figure.value > 0)
                        .map((figure) => (
                          <span key={figure.key} className={styles.figure}>
                            <RollingCount value={figure.value} reduced={reduced} /> {figure.label}
                          </span>
                        ))}
                    </span>
                    <span className={styles.srOnly}>
                      {figures
                        .filter((figure) => figure.value > 0)
                        .map((figure) => `, ${figure.value} ${figure.label}`)
                        .join("")}
                    </span>
                  </div>
                )}
                <ol className={styles.list}>
                  <AnimatePresence>
                    {group.rows.map((row, index) => {
                      // The clock passed in ticks once a minute, so a row can be a few seconds ahead of it.
                      const recent = time === "relative" && (!days || group.label === "Today") && row.stamp - now < 60_000 && now - row.stamp < 12 * HOUR;
                      const ago = relative(row.stamp, now);
                      const full = Number.isNaN(row.stamp) ? "" : formats.full.format(new Date(row.stamp));
                      const shown = time && full ? { label: recent ? ago.short : formats.clock.format(new Date(row.stamp)), full: recent ? `${ago.long}, ${full}` : full } : null;
                      return <TimelineRow key={row.id} row={row} last={index === group.rows.length - 1} expanded={expanded.has(row.id)} onToggle={() => toggle(row.id)} time={shown} gutter={opens} />;
                    })}
                  </AnimatePresence>
                </ol>
              </DaySection>
            );
          })}
        </AnimatePresence>
        <span className={styles.srOnly} role="status">
          {known.announcement}
        </span>
      </div>
    </RevealClock.Provider>
  );
}
