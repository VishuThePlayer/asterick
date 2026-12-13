/*
 * affectUI Message Actions, the "clean" variant (components/message-actions-clean.tsx).
 * MIT, (c) 2026 Florian Höller (adfects).
 * Kept: the bar of ghost icon buttons that stays quiet until its message ([data-ui-message]) is hovered or
 * something in it is focused, read from the wrapper's own pointer and focus events so a long reply is not
 * restyled as the pointer crosses it; one button with its own small tip whose word changes in place ("Copy" to
 * "Copied") and shows for a moment after the press; the copy icon that blurs into a tick; the regenerate arrow
 * that turns once per press; the polite status line for screen readers; the larger targets on touch; the
 * reduced-motion guard.
 * Changed: thumbs with the feedback row, the version switcher with MessageText, and read aloud are not taken:
 * the server keeps no votes, no versions and has no voice, and a control that does nothing is worse than none.
 * The glyphs are lucide's, as everywhere in the app, and the confirming tick is ink, not green (green means "on
 * and working" here). A quiet bar is hidden, not dimmed, and always shown on touch. The tip wears the app's
 * tooltip. The arrow does not keep turning while the new answer is written: the app has one looping mark and the
 * new reply shows it. The bar takes children, set after the buttons: the time, and how fast the reply came.
 */
import { Copy, RotateCw } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { copyText } from "./ToolCall";
import "./message-actions.css";

export type MessageActionKey = "copy" | "regenerate";

export type MessageActionsProps = {
  /** The message text: copied to the clipboard by Copy. */
  text?: string;
  /** Which actions to show, in this order. */
  actions?: MessageActionKey[];
  onCopy?: (text?: string) => void;
  /** Called when Regenerate is pressed. */
  onRegenerate?: () => void;
  /** The word for regenerate: its tip and its accessible name. */
  regenerateLabel?: string;
  /** Hidden until the message is hovered or focused (default true). Put data-ui-message on the message wrapper. */
  quiet?: boolean;
  /** Buttons at the end of the line instead of the start. */
  align?: "start" | "end";
  /** Accessible name of the bar. */
  label?: string;
  /** Set after the buttons: a time, a speed. */
  children?: ReactNode;
  className?: string;
};

/** Text that changes without a jump: the old one fades out underneath while the new one fades in. */
function Swap({ id, children }: { id: string; children: ReactNode }) {
  type Line = { id: string; node: ReactNode };
  const last = useRef<Line>({ id, node: children });
  const [shownId, setShownId] = useState(id);
  const [out, setOut] = useState<Line | null>(null);
  if (shownId !== id) {
    setShownId(id);
    setOut(last.current);
  }
  useEffect(() => {
    last.current = { id, node: children };
  });
  useEffect(() => {
    if (!out) return;
    const timer = window.setTimeout(() => setOut(null), 300);
    return () => window.clearTimeout(timer);
  }, [out]);
  return (
    <span className="ui-mac__swap">
      {out && (
        <span key={`out-${out.id}`} className="ui-mac__swap-item" data-out="" aria-hidden="true">
          {out.node}
        </span>
      )}
      <span key={id} className="ui-mac__swap-item">
        {children}
      </span>
    </span>
  );
}

const DEFAULT_ACTIONS: MessageActionKey[] = ["copy", "regenerate"];

export function MessageActions({
  text,
  actions = DEFAULT_ACTIONS,
  onCopy,
  onRegenerate,
  regenerateLabel = "Regenerate",
  quiet = true,
  align = "start",
  label = "Message actions",
  children,
  className,
}: MessageActionsProps) {
  /* ----- Quiet: the message wrapper ([data-ui-message]) lights the bar up ----- */
  // Read from the wrapper's own pointer and focus events and set on this bar only. A CSS :hover on the wrapper would
  // restyle the whole message (a long agent turn) each time the pointer crosses it while scrolling a chat.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = rootRef.current;
    const message = quiet ? element?.closest<HTMLElement>("[data-ui-message]") : null;
    if (!element || !message) return;
    let pointer = false;
    const sync = () => element.toggleAttribute("data-hot", pointer || message.contains(document.activeElement));
    const enter = () => ((pointer = true), sync());
    const leave = () => ((pointer = false), sync());
    const focus = () => requestAnimationFrame(sync);
    message.addEventListener("pointerenter", enter);
    message.addEventListener("pointerleave", leave);
    message.addEventListener("focusin", focus);
    message.addEventListener("focusout", focus);
    return () => {
      message.removeEventListener("pointerenter", enter);
      message.removeEventListener("pointerleave", leave);
      message.removeEventListener("focusin", focus);
      message.removeEventListener("focusout", focus);
      element.removeAttribute("data-hot");
    };
  }, [quiet]);

  /* ----- Status line for screen readers ----- */
  const [status, setStatus] = useState("");
  const announce = (line: string) => setStatus((old) => (old === line ? `${line} ` : line));

  /* ----- Copy ----- */
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(0), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = () => {
    // The tick confirms the press even where there is no clipboard (an insecure page, an old browser).
    if (text !== undefined) void copyText(text);
    onCopy?.(text);
    setCopied(Date.now());
    announce("Copied");
  };

  /* ----- Regenerate ----- */
  const [spin, setSpin] = useState(0);
  const regenerate = () => {
    setSpin((turns) => turns + 1);
    onRegenerate?.();
    announce(regenerateLabel);
  };

  const active = Boolean(copied);

  /* ----- One button with its tip ----- */
  const button = (options: { key: string; tip: string; name: string; onClick: () => void; children: ReactNode; flash?: boolean; done?: boolean }) => (
    <span className="ui-mac__item" key={options.key} data-flash={options.flash ? "" : undefined}>
      <button
        type="button"
        className={`ui-mac__btn ui-mac__btn--${options.key}`}
        aria-label={options.name}
        onClick={options.onClick}
        data-done={options.done ? "" : undefined}
      >
        {options.children}
      </button>
      <span className="ui-mac__tip" aria-hidden="true">
        <Swap id={options.tip}>{options.tip}</Swap>
      </span>
    </span>
  );

  const parts = [...new Set(actions)].map((key) =>
    key === "copy"
      ? button({
          key: "copy",
          tip: copied ? "Copied" : "Copy",
          name: copied ? "Copied" : "Copy message",
          onClick: copy,
          flash: Boolean(copied),
          done: Boolean(copied),
          children: (
            <span className="ui-mac__icon ui-mac__morph">
              <span className="ui-mac__layer" data-on={copied ? undefined : ""}>
                <Copy aria-hidden="true" />
              </span>
              <span className="ui-mac__layer" data-on={copied ? "" : undefined}>
                <svg viewBox="0 0 16 16" className="ui-mac__tick" aria-hidden="true">
                  <path d="M3.5 8.5 6.5 11.5 12.5 4.5" pathLength={1} />
                </svg>
              </span>
            </span>
          ),
        })
      : button({
          key: "regenerate",
          tip: regenerateLabel,
          name: regenerateLabel,
          onClick: regenerate,
          children: (
            <span className="ui-mac__icon">
              <span className="ui-mac__spin" key={spin} data-spin={spin ? "" : undefined}>
                <RotateCw aria-hidden="true" />
              </span>
            </span>
          ),
        }),
  );

  return (
    <div ref={rootRef} className={["ui-mac", className].filter(Boolean).join(" ")} data-quiet={quiet ? "" : undefined} data-active={active ? "" : undefined} data-align={align}>
      <div className="ui-mac__bar" role="group" aria-label={label}>
        {parts}
        {children != null && <span className="ui-mac__meta">{children}</span>}
      </div>
      <span className="ui-mac__sr" aria-live="polite">
        {status}
      </span>
    </div>
  );
}
