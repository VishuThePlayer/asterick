import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useMemo, type CSSProperties, type ReactNode } from "react";

import { useNow } from "../../jobs/hooks";
import { clock, elapsedMs, ratioOf, slowText, stageText, typicalText, type ImagePart } from "./imageReducer";
import { fieldColor, promptTint } from "./promptTint";
import "./image-card.css";

const isDark = () => typeof document !== "undefined" && document.documentElement.classList.contains("dark");

type FrameProps = {
  prompt: string;
  aspect: string;
  /** The frame's look: the stage while it runs, and whether it is done, failed or paused. */
  stage: string;
  state: "running" | "done" | "failed" | "paused";
  small?: boolean;
  label: string;
  children?: ReactNode;
  /** The real size once the picture is in: the frame takes its ratio, animated, while the picture comes into focus. */
  real?: { width: number; height: number } | null;
};

/**
 * The tray: paper, the prompt's own colour fields and stepped grain, at exactly the asked ratio so nothing moves when
 * the picture lands. With reduced motion the layers hold still; the stage still shows in how strong the colour is.
 */
export function ImageFrame({ prompt, aspect, stage, state, small = false, label, children, real = null }: FrameProps) {
  const reduced = !!useReducedMotion();
  const tint = useMemo(() => promptTint(prompt, isDark()), [prompt]);
  const [w, h] = real && real.width > 0 && real.height > 0 ? [real.width, real.height] : ratioOf(aspect);
  const style = { "--w": w, "--h": h } as CSSProperties;
  return (
    <motion.div
      layout={!reduced}
      transition={{ layout: { duration: 0.7, ease: [0.22, 1, 0.36, 1] } }}
      className={small ? "img-frame small" : "img-frame"}
      style={style}
      data-stage={stage}
      data-state={state}
      data-reduced={reduced || undefined}
      // While it develops the frame is the picture-to-be; once it holds buttons (open, a failure's actions) it is a group.
      role={state === "running" && !children ? "img" : "group"}
      aria-label={label}
    >
      <div className="img-layer img-fields" aria-hidden>
        {tint.fields.map((field, index) => (
          <span
            key={index}
            className="img-field"
            style={
              {
                left: `${field.x}%`,
                top: `${field.y}%`,
                width: `${field.size}%`,
                "--c": fieldColor(field, 0.9),
                "--dur": `${field.duration}s`,
                "--delay": `${field.delay}s`,
                "--dx": `${field.dx}%`,
                "--dy": `${field.dy}%`,
              } as CSSProperties
            }
          />
        ))}
      </div>
      <div className="img-layer img-band" aria-hidden />
      {children}
      <div className="img-layer img-grain" aria-hidden />
    </motion.div>
  );
}

type Props = { part: ImagePart; onCancel: () => void; cancelling: boolean };

/** A picture being made: the developing frame and one line of true stage text, the time, and Cancel. */
export function ImageDeveloping({ part, onCancel, cancelling }: Props) {
  const now = useNow();
  const reduced = !!useReducedMotion();
  const words = stageText(part.stage, part.ahead);
  const usual = slowText(elapsedMs(part.startedAt, now), part.typicalMs, part.stage) ?? typicalText(part.typicalMs);
  const frames = Math.max(1, Math.min(part.count, 2));
  return (
    <>
      <div className="image-grid">
        {Array.from({ length: frames }, (_, index) => (
          <ImageFrame key={index} prompt={part.prompt} aspect={part.aspect} stage={part.stage} state="running" label={`Generating image: ${part.prompt}`} />
        ))}
      </div>
      <div className="img-status">
        {/* The stage is announced when it changes; the ticking time is not. */}
        <span className="img-stage" aria-live="polite">
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              key={words}
              initial={{ opacity: 0, y: reduced ? 0 : 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: reduced ? 0 : -4 }}
              transition={{ duration: reduced ? 0.15 : 0.28, ease: [0.22, 1, 0.36, 1] }}
            >
              {words}
            </motion.span>
          </AnimatePresence>
        </span>
        <span className="img-time" aria-hidden>
          {clock(elapsedMs(part.startedAt, now))}
        </span>
        {usual && (
          <span className="img-usual" aria-hidden>
            {usual}
          </span>
        )}
        <button type="button" className="img-ghost" onClick={onCancel} disabled={cancelling}>
          {cancelling ? "Cancelling…" : "Cancel"}
        </button>
      </div>
    </>
  );
}
