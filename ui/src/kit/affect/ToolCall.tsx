/*
 * affectUI Tool Call Card and ToolCallGroup, the "clean" variant (components/tool-call-card-clean.tsx).
 * MIT, (c) 2026 Florian Höller (adfects).
 * Kept: the one-row head (icon, name, summary, status, chevron) as a button with aria-expanded, the body that grows
 * on grid-template-rows and is inert while shut, opening by itself when a call fails and shutting again on the next
 * run unless someone toggled it, the stopwatch, the JSON pretty-printer and tokenizer, the cap with a fade and
 * "Show all" (a very long block then scrolls inside), copy with the icon that turns into a drawn tick, the polite
 * live status for screen readers, the group that reads its cards and folds them into one line with their icons,
 * the count, the failures and the time, the larger touch target, and the reduced-motion guard.
 * Changed: no card, tile or shadow (a tool call does not wait for a decision, so it is a line and not a box); the
 * head hugs its words instead of spanning the column; every colour is our ink, with red for a failure only; the
 * blue spinner is the app's running dot and the blue disc with a tick is a drawn tick in ink; the shine that swept
 * over "Using tools…" is gone (the app has one looping mark and this is not it), the group shows the call in
 * flight instead; the section labels are sentence case, not small capitals; the error is a red sentence, not a
 * red panel, and Retry is left out because a single call cannot be run again from here; the live timer counts
 * whole seconds; the group's time is the finished calls plus the one in flight; a flat object that fits on one
 * line is printed on one line; a card takes children (the list of sources) between its arguments and its result;
 * the styles are a stylesheet on our tokens instead of an injected string.
 */
import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";

import { TextSwap } from "../transitions/TextSwap";
import "./tool-call.css";

/** `waiting`: the call asked him something and is held until he answers; its clock is the wait's. */
export type ToolCallStatus = "running" | "waiting" | "success" | "error";

export type ToolCallCardProps = {
  /** What the call does, in words: "Searched the web". */
  name: string;
  /** The tool's name as the agent calls it, shown in mono beside the arguments: "web_search". */
  callName?: string;
  /** A short summary: the query, the file. */
  summary?: ReactNode;
  /** A 14 px icon; a wrench when left out. */
  icon?: ReactNode;
  status: ToolCallStatus;
  /** Arguments the tool was called with: objects are pretty-printed, JSON strings parsed. */
  args?: unknown;
  /** What the tool returned: objects are pretty-printed, JSON strings parsed, other text shown as is. */
  result?: unknown;
  /** The error message, shown when the status is "error". */
  error?: string;
  /** The word beside the cross. */
  errorLabel?: string;
  /** When the call started (ms since epoch): the live timer counts from here. */
  startedAt?: number;
  /** Final duration in ms; otherwise measured while the card shows "running". */
  duration?: number;
  /** While "waiting": since when (ms since epoch). */
  waitingSince?: number;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Opens the card when the call fails and closes it again on the next run, unless someone toggled it. */
  openOnError?: boolean;
  /** Height in px after which arguments and result are capped with a fade and "Show all". */
  maxCodeHeight?: number;
  /** Extra sections between the arguments and the result. */
  children?: ReactNode;
  /** A second caption under the head, always shown: how its permission was settled, and Undo. */
  caption?: ReactNode;
  className?: string;
};

export type ToolCallGroupProps = {
  /** ToolCallCard elements: the group reads their name, summary, icon, status and duration. */
  children: ReactNode;
  /** The line once every call is done; "Used 3 tools" when left out. */
  label?: string;
  /** Total duration in ms; otherwise the sum of the cards' durations, or the time measured while running. */
  duration?: number;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
};

/* ---------- Card ---------- */

export function ToolCallCard({
  name,
  callName,
  summary,
  icon,
  status,
  args,
  result,
  error,
  errorLabel = "Failed",
  startedAt,
  duration,
  waitingSince,
  defaultOpen = false,
  open: openProp,
  onOpenChange,
  openOnError = true,
  maxCodeHeight = 220,
  children,
  caption,
  className,
}: ToolCallCardProps) {
  const id = useId();
  const [openState, setOpenState] = useState(defaultOpen);
  const open = openProp ?? openState;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setOpenState(next);
    onOpenChange?.(next);
  };

  // Open on failure, close again on the next run: only while nobody has toggled it by hand.
  const [prevStatus, setPrevStatus] = useState(status);
  const [autoOpened, setAutoOpened] = useState(false);
  if (status !== prevStatus) {
    setPrevStatus(status);
    if (openProp === undefined && openOnError) {
      if (status === "error" && !openState) {
        setOpenState(true);
        setAutoOpened(true);
      } else if (prevStatus === "error" && autoOpened) {
        setOpenState(false);
        setAutoOpened(false);
      }
    }
  }

  const waiting = status === "waiting";
  const measured = useStopwatch(status === "running" || waiting, waiting ? waitingSince : startedAt);
  const ms = status === "running" || waiting ? (measured ?? 0) : (duration ?? measured);

  const announce = waiting ? `${name}, waiting for you` : status === "running" ? name : status === "success" ? `${name}, done` : `${name}, ${errorLabel.toLowerCase()}${error ? `: ${error}` : ""}`;

  return (
    <div className={["ui-tclc", className].filter(Boolean).join(" ")} data-status={status} data-open={open || undefined}>
      <span className="ui-tclc-sr" role="status" aria-live="polite">
        {announce}
      </span>

      <button
        type="button"
        className="ui-tclc__head"
        aria-expanded={open}
        aria-controls={`${id}-body`}
        onClick={() => {
          setAutoOpened(false);
          setOpen(!open);
        }}
      >
        <span className="ui-tclc__icon" aria-hidden="true">
          {icon ?? <WrenchIcon />}
        </span>
        <span className="ui-tclc__main">
          <span className="ui-tclc__name">{name}</span>
          {summary != null && (
            <span className="ui-tclc__summary" dir="auto" title={typeof summary === "string" ? summary : undefined}>
              {summary}
            </span>
          )}
        </span>
        {(status !== "success" || ms != null) && (
          <span className="ui-tclc__status" key={status}>
            {status === "running" && <RunningDot />}
            {waiting && <WaitMark />}
            {status === "success" && <DoneTick />}
            {status === "error" && <ErrorIcon />}
            {waiting && <span className="ui-tclc__wait">Waiting for you</span>}
            <span className="ui-tclc__time">{status === "error" ? errorLabel : ms != null ? formatMs(ms, status === "running" || waiting) : null}</span>
          </span>
        )}
        <Chevron />
      </button>

      {caption != null && <div className="ui-tclc__caption">{caption}</div>}

      <div className="ui-tclc__body" id={`${id}-body`} inert={!open}>
        <div className="ui-tclc__clip">
          <div className="ui-tclc__sections">
            {status === "error" && (
              <p className="ui-tclc__error-text" dir="auto">
                {error ?? "The tool call failed."}
              </p>
            )}
            {args !== undefined && <CodeSection label="Arguments" note={callName} value={args} cap={maxCodeHeight} />}
            {args === undefined && callName && (
              <p className="ui-tclc__pending">
                <code className="ui-tclc__call">{callName}</code> was called without arguments.
              </p>
            )}
            {children}
            {result !== undefined ? (
              <CodeSection label="Result" value={result} cap={maxCodeHeight} />
            ) : status === "running" ? (
              <p className="ui-tclc__pending">Waiting for the result…</p>
            ) : null}
            {args === undefined && !callName && result === undefined && status === "success" && !children && <p className="ui-tclc__pending">No arguments or result.</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Group ---------- */

export function ToolCallGroup({ children, label, duration, defaultOpen = false, open: openProp, onOpenChange, className }: ToolCallGroupProps) {
  const id = useId();
  const [openState, setOpenState] = useState(defaultOpen);
  const open = openProp ?? openState;

  // Read the cards' props to summarise them in the head.
  const calls = Children.toArray(children)
    .filter(isValidElement)
    .map((card) => (card as ReactElement<Partial<ToolCallCardProps>>).props);
  const current = calls.filter((call) => call.status === "running" || call.status === "waiting").at(-1);
  const running = current !== undefined;
  const failed = calls.filter((call) => call.status === "error").length;

  // While a call runs: the calls that are over, plus the one in flight counted from the earliest start known.
  // After: the given total, or the sum when every card knows its own duration.
  const since = calls.reduce<number | undefined>(
    (min, call) => ((call.status === "running" || call.status === "waiting") && call.startedAt != null && (min == null || call.startedAt < min) ? call.startedAt : min),
    undefined,
  );
  const finished = calls.reduce((total, call) => total + (call.status === "running" || call.status === "waiting" ? 0 : (call.duration ?? 0)), 0);
  const measured = useStopwatch(running, since);
  const sum = calls.length && calls.every((call) => call.duration != null) ? finished : null;
  const ms = running ? finished + (measured ?? 0) : (duration ?? sum);

  const count = `Used ${calls.length.toLocaleString("en-US")} ${calls.length === 1 ? "tool" : "tools"}`;
  const title = running ? (current.name ?? "Using tools") : (label ?? count);
  // One icon per kind of tool, the three most recent.
  const kinds = calls.map((call) => call.callName ?? call.name);
  const icons = calls.filter((_, index) => kinds.lastIndexOf(kinds[index]) === index).slice(-3);

  return (
    <div className={["ui-tclc-group", className].filter(Boolean).join(" ")} data-running={running || undefined} data-open={open || undefined}>
      <span className="ui-tclc-sr" role="status" aria-live="polite">
        {running ? title : `${label ?? count}${failed ? `, ${failed} failed` : ""}`}
      </span>

      <button
        type="button"
        className="ui-tclc-group__head"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        onClick={() => {
          if (openProp === undefined) setOpenState(!open);
          onOpenChange?.(!open);
        }}
      >
        <span className="ui-tclc-group__stack" aria-hidden="true">
          {(running ? [current] : icons).map((call, index) => (
            <span className="ui-tclc__icon" key={`${call.callName ?? ""}-${index}`}>
              {call.icon ?? <WrenchIcon />}
            </span>
          ))}
        </span>
        <span className="ui-tclc-group__title">
          <TextSwap className="ui-tclc-group__label" text={title} />
          {running && current.summary != null && <span className="ui-tclc__summary">{current.summary}</span>}
          {failed > 0 && <span className="ui-tclc-group__failed">{failed} failed</span>}
          {(running || ms != null) && (
            <span className="ui-tclc__status" key={running ? "busy" : "done"}>
              {running ? <RunningDot /> : <DoneTick />}
              {ms != null && <span className="ui-tclc__time">{formatMs(ms, running)}</span>}
            </span>
          )}
        </span>
        <Chevron />
      </button>

      <div className="ui-tclc__body" id={`${id}-list`} inert={!open}>
        <div className="ui-tclc__clip">
          <div className="ui-tclc-group__list">{children}</div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Pieces ---------- */

const OPEN_MAX = 640;

/** A labelled block of code with copy and "Show all", for callers that build their own sections. */
export { CodeSection as ToolCode };

function CodeSection({ label, note, value, cap }: { label: string; note?: string; value: unknown; cap: number }) {
  const { text, json } = toText(value);
  const pre = useRef<HTMLPreElement>(null);
  const [full, setFull] = useState(false);
  const [height, setHeight] = useState(0);

  // The natural height of the block decides whether it needs the cap and how far "Show all" opens.
  useLayoutEffect(() => {
    const element = pre.current;
    const inner = element?.firstElementChild;
    if (!element || !inner) return;
    const measure = () => setHeight(element.scrollHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [text]);

  const capped = height > cap + 24;

  return (
    <div className="ui-tclc__section">
      <div className="ui-tclc__section-head">
        <span className="ui-tclc__label">
          {label}
          {note && <code className="ui-tclc__call">{note}</code>}
        </span>
        <CopyButton text={text} label={label.toLowerCase()} />
      </div>
      <pre
        ref={pre}
        className="ui-tclc__code"
        data-capped={(capped && !full) || undefined}
        data-scroll={(capped && full && height > OPEN_MAX) || undefined}
        // Open, a very long block stops at a few screens and scrolls inside.
        style={capped ? { maxHeight: full ? Math.min(height, OPEN_MAX) : cap } : undefined}
        tabIndex={capped && full && height > OPEN_MAX ? 0 : undefined}
      >
        <code>{json ? highlight(text) : text}</code>
      </pre>
      {capped && (
        <button type="button" className="ui-tclc__more" aria-expanded={full} onClick={() => setFull(!full)}>
          {full ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      className="ui-tclc__copy"
      data-copied={copied || undefined}
      aria-label={copied ? "Copied" : `Copy ${label}`}
      title={copied ? "Copied" : `Copy ${label}`}
      onClick={() => void copyText(text).then((ok) => ok && setCopied(true))}
    >
      <svg className="ui-tclc__copy-icon" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="5.5" y="5.5" width="8.5" height="8.5" rx="2" />
        <path d="M10.5 3.75v-.25A1.5 1.5 0 0 0 9 2H3.5A1.5 1.5 0 0 0 2 3.5V9a1.5 1.5 0 0 0 1.5 1.5h.25" />
      </svg>
      <svg className="ui-tclc__copy-done" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3.5 8.4 6.6 11.3 12.5 4.9" pathLength={1} />
      </svg>
    </button>
  );
}

/** The app's running dot (ui.css), in a box the size of the other marks. */
function RunningDot() {
  return (
    <span className="ui-tclc__mark" aria-hidden="true">
      <span className="status-dot status-running" />
    </span>
  );
}

/** Held for him: a still amber dot, the one colour that means "needs you". */
function WaitMark() {
  return (
    <span className="ui-tclc__mark" aria-hidden="true">
      <span className="ui-tclc__wait-dot" />
    </span>
  );
}

function DoneTick() {
  return (
    <svg className="ui-tclc__ok" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.5 8.4 6.6 11.3 12.5 4.9" pathLength={1} />
    </svg>
  );
}

function ErrorIcon() {
  return (
    <svg className="ui-tclc__err" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5" />
    </svg>
  );
}

function Chevron() {
  return (
    <svg className="ui-tclc__chevron" viewBox="0 0 12 12" aria-hidden="true">
      <path d="M3.5 5.25 6 7.75l2.5-2.5" />
    </svg>
  );
}

function WrenchIcon() {
  return (
    <svg viewBox="0 0 16 16">
      <path d="M10.2 2.4a3.5 3.5 0 0 0-4.3 4.6L2.6 10.3a1.4 1.4 0 0 0 2 2L7.9 9a3.5 3.5 0 0 0 4.6-4.3l-2 2-1.6-.4-.4-1.6 1.7-2.3Z" />
    </svg>
  );
}

/* ---------- Helpers ---------- */

/** Live ms while running, the final value after. */
function useStopwatch(running: boolean, startedAt: number | undefined) {
  const start = useRef<number | null>(null);
  const [ms, setMs] = useState<number | null>(null);
  useEffect(() => {
    if (!running) {
      if (start.current !== null) {
        setMs(Date.now() - start.current);
        start.current = null;
      }
      return;
    }
    start.current = startedAt ?? Date.now();
    const tick = () => setMs(Date.now() - (start.current ?? Date.now()));
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [running, startedAt]);
  return ms;
}

/** 0.4s, 12.3s, 2m 05s, 3h 12m. The live timer counts whole seconds, so it changes once a second and not ten times. */
export function formatMs(ms: number, live: boolean) {
  if (ms < 60_000) return live ? `${Math.floor(ms / 1000)}s` : `${(Math.max(1, Math.round(ms / 100)) / 10).toFixed(1)}s`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  const hours = Math.floor(seconds / 3600);
  if (hours < 24) return `${hours}h ${String(Math.floor(seconds / 60) % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** A flat object that fits on one line stays on one line; anything else is indented. */
function pretty(value: unknown): string | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value) && Object.values(value).every((item) => typeof item !== "object" || item === null)) {
    const line = `{ ${Object.entries(value)
      .map(([key, item]) => `${JSON.stringify(key)}: ${JSON.stringify(item)}`)
      .join(", ")} }`;
    if (line.length <= 76) return line;
  }
  return JSON.stringify(value, null, 2);
}

function toText(value: unknown): { text: string; json: boolean } {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const text = pretty(JSON.parse(trimmed));
        if (text !== undefined) return { text, json: true };
      } catch {
        /* not JSON: shown as plain text */
      }
    }
    return { text: value, json: false };
  }
  try {
    const text = pretty(value);
    return text === undefined ? { text: String(value), json: false } : { text, json: true };
  } catch {
    return { text: String(value), json: false };
  }
}

// Strings (keys when followed by a colon), literals and numbers; everything else stays punctuation.
const TOKEN = /("(?:[^"\\]|\\.)*")(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

function highlight(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = new RegExp(TOKEN.source, "g");
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index));
    if (match[1] && match[2]) {
      out.push(
        <span key={match.index} className="ui-tclc__t-key">
          {match[1]}
        </span>,
        match[2],
      );
    } else {
      const kind = match[1] ? "str" : /^[tfn]/.test(match[0]) ? "lit" : "num";
      out.push(
        <span key={match.index} className={`ui-tclc__t-${kind}`}>
          {match[0]}
        </span>,
      );
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers and non-secure contexts.
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}
