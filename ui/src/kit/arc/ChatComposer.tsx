/*
 * Arc (uiarc.dev) Chat Thread: the composer half (ChatComposer). MIT, (c) 2026 Elia Kuratli.
 * Kept: the field and the button in one rounded box with the button riding the bottom edge; the autosize (a
 * hidden mirror holds the text, the field follows its measured height on a spring with no overshoot, up to a
 * cap, then scrolls); Enter sends, Shift+Enter breaks the line, and a composition in progress is left alone; the
 * button that is only a mark until there is something to send; the arrow that leaves upward as the message
 * goes and a new one that rises in; focus stays in the field after sending.
 * Changed: attachments (button, tray, paste, drop) are not taken, the server takes text only. The same button
 * becomes Stop while a reply is written: the square arrives the way a new arrow does (after BoardUI's agent
 * composer, MIT, where Stop takes Send's place as the quiet button). The ready button is ink and Stop's square
 * is red, the app's meanings. The words are serif, since they are his. The cap is eight lines.
 */
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion } from "motion/react";
import { ArrowUp, Square } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";

import { isTouch } from "../../ui/isTouch";
import { motionTokens } from "./motion-tokens";
import styles from "./chat-composer.module.css";

const { spring, duration, ease } = motionTokens;
const standard = [...ease.standard] as [number, number, number, number];
const LINE = 24;
const PAD = 16;

function useAutoHeight(mirror: RefObject<HTMLElement | null>, maxHeight: number, reduced: boolean) {
  const height = useMotionValue<number | "auto">("auto");
  const measured = useRef(false);
  useLayoutEffect(() => {
    const node = mirror.current;
    if (!node) return;
    const fit = () => {
      const target = Math.min(maxHeight, node.offsetHeight);
      if (!measured.current || reduced) {
        height.jump(target);
        measured.current = true;
        return;
      }
      animate(height, target, spring.smooth);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [height, maxHeight, mirror, reduced]);
  return height;
}

export interface ChatComposerProps {
  onSend: (text: string) => void;
  /** A reply is being written: the button stops it. */
  running?: boolean;
  onStop?: () => void;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Lines before the field scrolls. */
  maxLines?: number;
  className?: string;
  /** Words put into the box from outside (Edit prompt); a new `key` puts them in again. */
  fill?: { text: string; key: number } | null;
  /** Sending needs no words when something is attached. */
  allowEmpty?: boolean;
}

/** The message box: autosizing text and one button that sends, or stops what is being written. */
export function ChatComposer({ onSend, running = false, onStop, placeholder = "Message", disabled, autoFocus, maxLines = 8, className, fill, allowEmpty = false }: ChatComposerProps) {
  const reduced = !!useReducedMotion();
  const [text, setText] = useState("");
  const [sent, setSent] = useState(0);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const height = useAutoHeight(mirrorRef, maxLines * LINE + PAD, reduced);
  const ready = !disabled && !running && (text.trim().length > 0 || allowEmpty);

  useEffect(() => {
    if (!fill) return;
    setText(fill.text);
    areaRef.current?.focus();
  }, [fill]);

  const send = () => {
    if (!ready) return;
    onSend(text.trim());
    setText("");
    setSent((count) => count + 1);
    // On a phone the keyboard goes away, so the reply has the screen.
    if (isTouch()) areaRef.current?.blur();
    else areaRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // A phone's keyboard has no Shift+Enter: there Enter starts a line and the button sends.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !isTouch()) {
      event.preventDefault();
      send();
    }
  };

  const mode = running ? "stop" : "send";
  return (
    <div className={[styles.box, className].filter(Boolean).join(" ")} data-disabled={disabled || undefined}>
      <motion.div className={styles.field} style={{ height }}>
        <div ref={mirrorRef} className={styles.mirror} aria-hidden="true">
          {text}
          {"\u200b"}
        </div>
        <textarea
          ref={areaRef}
          className={styles.textarea}
          value={text}
          rows={1}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          aria-label="Message"
          aria-keyshortcuts="Enter"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </motion.div>
      <button
        type="button"
        className={styles.send}
        data-mode={mode}
        data-ready={ready || running || undefined}
        aria-label={running ? "Stop" : "Send message"}
        title={running ? "Stop writing" : "Send (Enter). Shift+Enter starts a new line"}
        aria-disabled={!ready && !running}
        onClick={running ? onStop : send}
      >
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            key={`${mode}-${sent}`}
            className={styles.sendIcon}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -18, transition: { duration: duration.fast, ease: standard } }}
            transition={reduced ? { duration: duration.fast } : spring.snappy}
          >
            {running ? <Square size={12} strokeWidth={0} fill="currentColor" aria-hidden="true" /> : <ArrowUp size={16} strokeWidth={2.25} aria-hidden="true" />}
          </motion.span>
        </AnimatePresence>
      </button>
    </div>
  );
}
