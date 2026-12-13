/*
 * affectUI Email Draft (Clean). MIT, github.com/flohoeller/affectui.
 * Kept: the shape of the card (the record it is about heads it; then the words; then a last row with its state and
 * the decision), the middle that alone glides to its new height, click the words to edit them in the same box (the
 * field grows with its text, Ctrl+Enter sends, Escape leaves), variants as a row of small buttons with ghost tools
 * beside them and a hint at the far end, the draft dimming while it is sent, and the one-line receipt it folds
 * into afterwards.
 * Changed: it is not about email, so the recipient menu and the attachment are gone and every slot takes our own
 * content; what it answers is quoted behind a rule; the words are serif (they will be published); the skin is our
 * card (a tone, no shadow) and our buttons; state is passed in, because sending here is a server call, not a timer.
 */
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import "./draft-card.css";

export type DraftVariant = { id: string; label: string };

type Props = {
  label: string;
  who: ReactNode;
  when?: ReactNode;
  /** At the far end of the record: the one fact that changes with time. */
  due?: ReactNode;
  /** What the draft answers. */
  subject?: ReactNode;
  text: string;
  onText: (text: string) => void;
  editing: boolean;
  onEditing: (editing: boolean) => void;
  editLabel: string;
  invalid?: boolean;
  /** Other drafts of the same thing; choosing one is the caller's business. */
  variants?: DraftVariant[];
  variant?: string;
  onVariant?: (id: string) => void;
  /** Ghost icon buttons after the variants (class `draft-card__tool`). */
  tools?: ReactNode;
  hint?: ReactNode;
  hintOver?: boolean;
  phase: "draft" | "sending" | "done";
  /** The one line the card folds into once decided. */
  receipt?: ReactNode;
  /** The left of the last row: where it stands. */
  state?: ReactNode;
  /** The decision, primary last. */
  buttons: ReactNode;
  /** Under the last row: folded detail, a task line. */
  below?: ReactNode;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
};

export function DraftCard({ label, who, when, due, subject, text, onText, editing, onEditing, editLabel, invalid, variants = [], variant, onVariant, tools, hint, hintOver, phase, receipt, state, buttons, below, onKeyDown }: Props) {
  const inner = useRef<HTMLDivElement>(null);
  const outer = useSmoothHeight(inner);
  const field = useRef<HTMLTextAreaElement>(null);

  // The edit field grows with its text
  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [editing, text]);

  // Opening the field puts the caret at the end
  useLayoutEffect(() => {
    const element = field.current;
    if (!editing || !element) return;
    element.focus({ preventScroll: true });
    element.setSelectionRange(element.value.length, element.value.length);
  }, [editing]);

  const open = phase !== "done";
  return (
    <article className="draft-card" data-phase={phase} tabIndex={0} aria-label={label} onKeyDown={onKeyDown}>
      {/* The record the draft is about */}
      <header className="draft-card__record">
        <span className="draft-card__who">{who}</span>
        {when && <span className="draft-card__when">{when}</span>}
        {due && <span className="draft-card__due">{due}</span>}
      </header>

      {/* Draft <-> receipt: only this part glides to its new height, the last row below always stays in view */}
      <div className="draft-card__outer" ref={outer}>
        <div ref={inner}>
          {open ? (
            <div className="draft-card__draft" data-sending={phase === "sending" ? "" : undefined}>
              {subject && <div className="draft-card__subject">{subject}</div>}
              <div className="draft-card__body">
                {editing ? (
                  <textarea
                    ref={field}
                    className="draft-card__edit"
                    dir="auto"
                    value={text}
                    aria-label={editLabel}
                    aria-invalid={invalid || undefined}
                    onChange={(event) => onText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== "Escape") return;
                      event.stopPropagation();
                      // The card takes the focus back, so its keys keep working.
                      event.currentTarget.closest<HTMLElement>(".draft-card")?.focus({ preventScroll: true });
                      onEditing(false);
                    }}
                    onBlur={() => onEditing(false)}
                  />
                ) : (
                  <button type="button" key={variant} className="draft-card__text" dir="auto" title="Click to edit (E)" onClick={() => onEditing(true)}>
                    {text}
                  </button>
                )}
              </div>
              <div className="draft-card__tune">
                <div className="draft-card__tones" role="group" aria-label="Drafts and tools">
                  {variants.length > 1 &&
                    variants.map((one) => (
                      <button key={one.id} type="button" aria-pressed={one.id === variant} onClick={() => onVariant?.(one.id)}>
                        {one.label}
                      </button>
                    ))}
                  {tools}
                </div>
                {hint && (
                  <span className="draft-card__hint" data-over={hintOver || undefined}>
                    {hint}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="draft-card__receipt" role="status">
              {receipt}
            </div>
          )}
        </div>
      </div>

      {/* The last row of the card: its state, and the decision */}
      {open && (
        <div className="draft-card__foot">
          {state && <span className="draft-card__state">{state}</span>}
          <div className="draft-card__buttons">{buttons}</div>
        </div>
      )}
      {below && <div className="draft-card__below">{below}</div>}
    </article>
  );
}

/** The mark at the head of a receipt: a tick on a green wash for done, a cross on grey for discarded. */
export function ReceiptIcon({ tone }: { tone: "ok" | "muted" }) {
  return (
    <span className="draft-card__receipt-icon" data-tone={tone} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        {tone === "ok" ? <path d="m6 12.5 4 4 8-9" /> : <path d="M7 7l10 10M17 7 7 17" />}
      </svg>
    </span>
  );
}

/** The outer box follows the inner box's height, with a transition after the first frame */
function useSmoothHeight(inner: RefObject<HTMLElement | null>) {
  const outer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const sync = () => {
      o.style.height = `${i.offsetHeight}px`;
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(i);
    const frame = requestAnimationFrame(() => o.setAttribute("data-smooth", ""));
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [inner]);
  return outer;
}
