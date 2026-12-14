/*
 * Arc (uiarc.dev) Toast Stack. MIT, (c) 2026 Elia Kuratli.
 * Kept: the stack itself. New toasts come in at the front and older ones tuck behind it, each a step smaller and
 * 14 px higher, taking the front toast's height so their edges line up; hovering or focusing the stack fans it out
 * into a list. All geometry lives in motion values and every change retargets the running springs, so quick toasts
 * never queue. Timers stop while the stack is open, while a toast is dragged and while the tab is hidden, and keep
 * the time that was left. A swipe to the right throws a toast away (it follows the finger 1:1, resists to the left,
 * and a release is judged by where its velocity would land); Esc on a toast dismisses it; focus is handed to the next
 * toast or back to where it came from; Alt+T moves the focus into the stack. Reduced motion fades in place.
 * Changed: a toast is the app's own shape (one sentence, a tone, an optional action with an icon, optional smaller
 * choices, a duration), so Arc's title/description/type and its update-in-place morph are not taken. A toast may opt
 * out of pausing (`pauseOnHover: false`, when something else owns the clock) and a timed toast draws its time as a
 * line that drains. Showing the sentence that is already in front restarts it instead of stacking a copy. The
 * arrival and departure are transitions.dev's "Toast" (16 px, 0.97, a 2 px blur, 350 ms in, 250 ms out) in place of
 * the slide from under the edge. It is always pinned inside its positioned parent, bottom centre.
 */
import { CircleAlert, X, type LucideIcon } from "lucide-react";
import { AnimatePresence, animate, motion, useMotionValue, usePresence, useReducedMotion, useTransform } from "motion/react";
import type { Transition } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FocusEvent, KeyboardEvent, MouseEvent, PointerEvent as ReactPointerEvent } from "react";

import { focusNow, isUndoKey, resumeWith } from "./toastKeys";
import { motionTokens } from "./motion-tokens";
import styles from "./toast-stack.module.css";

/** `shortcut`: the action also runs on Ctrl+Z (Cmd+Z), shown beside its label, while the toast is at the front. */
export type ToastAction = { label: string; icon?: LucideIcon; onClick: () => void; shortcut?: "undo" };
export type ToastOptions = {
  message: string;
  /** Errors stay until dismissed. */
  tone?: "default" | "error";
  action?: ToastAction;
  /** Smaller follow-up choices, such as a reason. */
  choices?: ToastAction[];
  duration?: number;
  /** Off when something else owns the clock. */
  pauseOnHover?: boolean;
};
export type ToastApi = { show: (options: ToastOptions) => number; dismiss: (id?: number) => void };

type ToastRecord = { id: number; message: string; tone: "default" | "error"; action?: ToastAction; choices?: ToastAction[]; duration: number; pausable: boolean; version: number };
export type ToastStore = ToastApi & { subscribe: (listener: () => void) => () => void; getSnapshot: () => ToastRecord[] };
type Target = { y: number; scale: number; height: number; opacity: number; content: number };

/** Each tucked toast shows this many pixels above the one in front of it. */
const PEEK = 14;
/** Space between toasts when the stack is open. */
const GAP = 8;
/** Tucked toasts shrink by this much per step back. */
const STEP = 0.05;
/** A swipe this far right has faded most of the way out. */
const SWIPE_FADE = 280;
const EMPTY: ToastRecord[] = [];

/** transitions.dev "Toast": how far it travels, how small it starts, how blurred, and for how long each way. */
const ARRIVE = { distance: 16, scale: 0.97, blur: 2, open: 0.35, close: 0.25 };
const standard = [...motionTokens.ease.standard] as [number, number, number, number];
const fade: Transition = { duration: motionTokens.duration.fast, ease: standard };
const reducedFade: Transition = { duration: motionTokens.duration.fast, ease: standard };
const arrive: Transition = { duration: ARRIVE.open, ease: standard };
const depart: Transition = { duration: ARRIVE.close, ease: standard };

/** Where a release at this velocity would come to rest, using a fast scroll deceleration. */
const project = (velocity: number) => ((velocity / 1000) * 0.99) / (1 - 0.99);
/** Resistance past an edge: the pull keeps moving, but less and less, the way a scroll view overscrolls. */
const rubberBand = (distance: number, dimension: number) => (1 - 1 / ((distance * 0.55) / dimension + 1)) * dimension;
const subscribeVisibility = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};
const getServerSnapshot = () => EMPTY;
const focusVisible = (element: Element) => {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
};

/**
 * Closed, tucked toasts take the front toast's height so their edges line up; open, each takes its own and they stack with a gap.
 * The list is the hover target and is sized to cover the gaps, so moving between open toasts never collapses the stack.
 */
function layoutStack(toasts: ToastRecord[], heights: Record<number, number>, expanded: boolean, visibleToasts: number) {
  const first = toasts[0];
  const front = first ? (heights[first.id] ?? 0) : 0;
  const tops = toasts.reduce<number[]>((sum, item, index) => [...sum, (sum[index] ?? 0) + (index < visibleToasts ? (heights[item.id] ?? 0) + GAP : 0)], [0]);
  const targets = toasts.map((item, index): Target => {
    const visible = index < visibleToasts;
    const depth = Math.min(index, visibleToasts);
    return expanded
      ? { y: -(tops[index] ?? 0), scale: 1, height: heights[item.id] ?? 0, opacity: visible ? 1 : 0, content: 1 }
      : { y: -PEEK * depth, scale: 1 - STEP * depth, height: index === 0 ? (heights[item.id] ?? 0) : front, opacity: visible ? 1 : 0, content: index === 0 ? 1 : 0 };
  });
  const listHeight = !toasts.length ? 0 : expanded ? (tops[toasts.length] ?? 0) - GAP : front + PEEK * (Math.min(toasts.length, visibleToasts) - 1);
  return { targets, listHeight };
}

/** The queue, outside React, so anything may show a toast. `base` is the default lifetime; errors wait to be dismissed. */
export function createToastStore(base = 5000, limit = 12): ToastStore {
  let toasts: ToastRecord[] = [];
  let seq = 0;
  const listeners = new Set<() => void>();
  const commit = (next: ToastRecord[]) => {
    toasts = next;
    listeners.forEach((listener) => listener());
  };
  const show: ToastApi["show"] = (options) => {
    const tone = options.tone ?? "default";
    const front = toasts[0];
    // The same plain sentence again: its clock starts over, and no copy is stacked.
    if (front && front.message === options.message && front.tone === tone && !front.action && !front.choices && !options.action && !options.choices) {
      commit(toasts.map((item) => (item === front ? { ...front, version: front.version + 1 } : item)));
      return front.id;
    }
    seq += 1;
    const record: ToastRecord = { id: seq, message: options.message, tone, action: options.action, choices: options.choices, duration: tone === "error" ? Infinity : (options.duration ?? base), pausable: options.pauseOnHover ?? true, version: 0 };
    commit([record, ...toasts].slice(0, limit));
    return record.id;
  };
  const dismiss: ToastApi["dismiss"] = (id) => {
    if (id === undefined) {
      if (toasts.length) commit([]);
      return;
    }
    if (toasts.some((item) => item.id === id)) commit(toasts.filter((item) => item.id !== id));
  };
  return {
    show,
    dismiss,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => toasts,
  };
}

type Gesture = { pointerId: number; startX: number; startY: number; origin: number; active: boolean; samples: { t: number; x: number }[] };

interface ToastItemProps {
  toast: ToastRecord;
  target: Target;
  expanded: boolean;
  front: boolean;
  hidden: boolean;
  paused: boolean;
  reduce: boolean;
  store: ToastStore;
  onMeasure: (id: number, height: number) => void;
  onDragChange: (dragging: boolean) => void;
  onTap: () => void;
  onHandOff: (leaving: HTMLElement, keyboard: boolean) => void;
}

function ToastItem({ toast, target, expanded, front, hidden, paused, reduce, store, onMeasure, onDragChange, onTap, onHandOff }: ToastItemProps) {
  const { id } = toast;
  const [isPresent, safeToRemove] = usePresence();
  const itemRef = useRef<HTMLLIElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // Stack geometry lives in motion values, so following the stack, a finger, or a timer never re-renders React per frame.
  const y = useMotionValue(0);
  const scale = useMotionValue(1);
  const height = useMotionValue(0);
  const opacity = useMotionValue(0);
  const blur = useMotionValue(0);
  const filter = useTransform(blur, (value) => (value > 0.05 ? `blur(${value}px)` : "none"));
  const contentOpacity = useMotionValue(1);
  const x = useMotionValue(0);
  const swipeFade = useTransform(x, (value) => (value > 0 ? 1 - Math.min(value / SWIPE_FADE, 1) * 0.75 : 1));
  /** The expanded state the last target was applied under; null until the toast has entered. */
  const applied = useRef<boolean | null>(null);
  const swiped = useRef(false);
  const remaining = useRef(toast.duration);
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const pointerType = useRef("mouse");
  const timed = Number.isFinite(toast.duration) && toast.duration > 0;
  // The clock stops while the window is away: an Undo he could not see does not run out.
  const [away, setAway] = useState(() => typeof document !== "undefined" && (document.visibilityState === "hidden" || !document.hasFocus()));
  useEffect(() => {
    const read = () => {
      const gone = document.visibilityState === "hidden" || !document.hasFocus();
      if (!gone) remaining.current = resumeWith(remaining.current);
      setAway(gone);
    };
    window.addEventListener("focus", read);
    window.addEventListener("blur", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      window.removeEventListener("focus", read);
      window.removeEventListener("blur", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, []);
  const held = (paused && toast.pausable) || away;

  // Measure before the first paint, so the stack knows the toast's height when it arrives.
  useLayoutEffect(() => {
    const node = contentRef.current;
    if (!node) return;
    onMeasure(id, node.offsetHeight);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => onMeasure(id, node.offsetHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, [id, onMeasure]);

  // Every stack change retargets the running springs from wherever they are, so rapid toasts and hover changes never queue.
  useLayoutEffect(() => {
    if (!isPresent || target.height <= 0) return;
    const entering = applied.current === null;
    const morph = !entering && applied.current !== expanded;
    applied.current = expanded;
    if (reduce) {
      y.jump(target.y);
      scale.jump(target.scale);
      height.jump(target.height);
      animate(opacity, target.opacity, reducedFade);
      animate(contentOpacity, target.content, reducedFade);
      return;
    }
    if (entering) {
      // transitions.dev "Toast": it arrives from 16 px below, a little small and out of focus.
      y.jump(target.y + ARRIVE.distance);
      scale.jump(target.scale * ARRIVE.scale);
      height.jump(target.height);
      contentOpacity.jump(target.content);
      opacity.jump(0);
      blur.jump(ARRIVE.blur);
      animate(y, target.y, arrive);
      animate(scale, target.scale, arrive);
      animate(blur, 0, arrive);
      animate(opacity, target.opacity, arrive);
      return;
    }
    const spring = morph ? motionTokens.spring.morph : motionTokens.spring.smooth;
    animate(y, target.y, spring);
    animate(scale, target.scale, spring);
    animate(height, target.height, spring);
    animate(opacity, target.opacity, fade);
    animate(contentOpacity, target.content, fade);
  }, [blur, contentOpacity, expanded, height, isPresent, opacity, reduce, scale, target.content, target.height, target.opacity, target.scale, target.y, y]);

  // Showing the same sentence again restarts the clock; pausing keeps whatever time is left.
  useEffect(() => {
    remaining.current = toast.duration;
  }, [toast.version, toast.duration]);
  useEffect(() => {
    if (!isPresent || held || !timed) return;
    const started = performance.now();
    const timer = window.setTimeout(() => store.dismiss(id), Math.max(remaining.current, 0));
    return () => {
      window.clearTimeout(timer);
      remaining.current -= performance.now() - started;
    };
  }, [id, isPresent, held, timed, store, toast.version]);

  // Leaving: hand focus on before the toast turns inert, then go the way it came. A thrown one keeps flying.
  useEffect(() => {
    if (isPresent) return;
    const node = itemRef.current;
    if (node) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && node.contains(active)) onHandOff(node, focusVisible(active));
      node.setAttribute("inert", "");
    }
    const done = () => safeToRemove?.();
    if (reduce) {
      void animate(opacity, 0, reducedFade).then(done);
      return;
    }
    if (!swiped.current) {
      animate(y, y.get() + ARRIVE.distance, depart);
      animate(scale, scale.get() * ARRIVE.scale, depart);
      animate(blur, ARRIVE.blur, depart);
    }
    void animate(opacity, 0, swiped.current ? { duration: 0.22, ease: standard } : depart).then(done);
  }, [blur, isPresent, onHandOff, opacity, reduce, safeToRemove, scale, y]);

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    pointerType.current = event.pointerType;
    suppressClick.current = false;
    if (event.button !== 0 || !isPresent || (event.target as Element).closest("button, a")) return;
    // Catch a toast that is still springing back, from exactly where it is.
    x.stop();
    gesture.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, origin: x.get(), active: false, samples: [] };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (!current.active) {
      const dx = event.clientX - current.startX, dy = event.clientY - current.startY;
      if (Math.hypot(dx, dy) < 6) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        gesture.current = null;
        return;
      }
      // Start following from here, so crossing the slop never makes the toast jump.
      current.active = true;
      current.startX = event.clientX;
      suppressClick.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.dataset.dragging = "";
      window.getSelection()?.removeAllRanges();
      onDragChange(true);
    }
    const raw = current.origin + event.clientX - current.startX;
    // Right follows the finger 1:1; left is the wrong way, so it resists like an overscroll.
    x.set(raw >= 0 ? raw : -rubberBand(-raw, event.currentTarget.offsetWidth));
    current.samples.push({ t: event.timeStamp, x: raw });
    while (current.samples.length > 2 && event.timeStamp - (current.samples[0]?.t ?? 0) > 100) current.samples.shift();
  }

  function onPointerEnd(event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (!current.active) return;
    delete event.currentTarget.dataset.dragging;
    onDragChange(false);
    const first = current.samples[0], last = current.samples[current.samples.length - 1];
    // A finger that stopped before lifting carries no throw.
    const velocity = cancelled || !first || !last || last.t === first.t || event.timeStamp - last.t > 60 ? 0 : ((last.x - first.x) / (last.t - first.t)) * 1000;
    const width = event.currentTarget.offsetWidth;
    const offset = x.get();
    if (!cancelled && offset > 0 && velocity > -200 && offset + project(velocity) > width * 0.4) {
      swiped.current = true;
      if (!reduce) animate(x, width + 40, { type: "spring", visualDuration: 0.32, bounce: 0, velocity: Math.max(velocity, 0) });
      store.dismiss(id);
      return;
    }
    if (reduce) x.jump(0);
    else animate(x, 0, { ...motionTokens.spring.snappy, velocity: offset < 0 ? velocity * 0.3 : velocity });
  }

  function onCardClick(event: MouseEvent<HTMLDivElement>) {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    // Touch has no hover, so a tap on the card opens or closes the stack instead.
    if (pointerType.current !== "mouse" && !(event.target as Element).closest("button, a")) onTap();
  }

  function onKeyDown(event: KeyboardEvent<HTMLLIElement>) {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    store.dismiss(id);
  }

  // An action does its work and the toast goes: it has said what it had to say.
  const run = (action: ToastAction) => {
    action.onClick();
    store.dismiss(id);
  };
  const ActionIcon = toast.action?.icon;
  // The front toast's Undo answers its key.
  const keyed = front && isPresent && toast.action?.shortcut === "undo" ? toast.action : null;
  useEffect(() => {
    if (!keyed) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || !isUndoKey(event, focusNow())) return;
      event.preventDefault();
      run(keyed);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // `run` dismisses this toast; it reads only the store and the id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyed]);

  return (
    <motion.li ref={itemRef} className={styles.item} style={{ y, scale, height, opacity, filter, zIndex: toast.id }} data-front={front} data-expanded={expanded} inert={hidden} onKeyDown={onKeyDown}>
      <motion.div className={styles.card} style={{ x, opacity: swipeFade }} data-tone={toast.tone} role={toast.tone === "error" ? "alert" : "status"} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={(event) => onPointerEnd(event, false)} onPointerCancel={(event) => onPointerEnd(event, true)} onClick={onCardClick}>
        <motion.div ref={contentRef} className={styles.content} style={{ opacity: contentOpacity }}>
          <div className={styles.row}>
            {toast.tone === "error" && <span className={styles.icon} aria-hidden="true"><CircleAlert width={16} height={16} strokeWidth={1.75} /></span>}
            <span className={styles.copy}>{toast.message}</span>
            {toast.action && (
              <button type="button" className={styles.action} onClick={() => run(toast.action as ToastAction)}>
                {ActionIcon && <ActionIcon width={14} height={14} strokeWidth={1.75} aria-hidden="true" />}
                {toast.action.label}
                {toast.action.shortcut === "undo" && <kbd className={styles.key} data-undo-key="">{isMac() ? "⌘Z" : "Ctrl+Z"}</kbd>}
              </button>
            )}
            <button type="button" className={styles.close} aria-label="Dismiss" onClick={() => store.dismiss(id)}>
              <X width={16} height={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          {toast.choices && (
            <div className={styles.choices}>
              {toast.choices.map((choice) => (
                <button key={choice.label} type="button" className={styles.choice} onClick={() => run(choice)}>
                  {choice.label}
                </button>
              ))}
            </div>
          )}
          {timed && <span key={toast.version} className={styles.timer} data-paused={held} style={{ animationDuration: `${toast.duration}ms` }} aria-hidden="true" />}
        </motion.div>
      </motion.div>
    </motion.li>
  );
}

export interface ToastStackProps {
  store: ToastStore;
  /** Accessible name of the notification region. */
  label?: string;
  /** How many toasts show at once. Older ones wait behind and return as the front ones close. */
  visibleToasts?: number;
  /** Alt+T moves focus into the stack. */
  hotkey?: boolean;
  className?: string;
}

/**
 * The viewport of the stack, pinned to the bottom centre of its nearest positioned ancestor. New toasts arrive at the
 * front, older ones tuck behind, and hovering or focusing the stack fans it out into a list.
 */
export function ToastStack({ store, label = "Notifications", visibleToasts = 3, hotkey = true, className }: ToastStackProps) {
  const toasts = useSyncExternalStore(store.subscribe, store.getSnapshot, getServerSnapshot);
  const reduce = !!useReducedMotion();
  const pageHidden = useSyncExternalStore(subscribeVisibility, () => document.visibilityState === "hidden", () => false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tapped, setTapped] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [heights, setHeights] = useState<Record<number, number>>({});
  const regionRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  if (tapped && toasts.length === 0) setTapped(false);
  if (hovered && toasts.length === 0) setHovered(false);
  // One toast has nothing behind it to fan out, but resting the pointer on it still holds its clock.
  const expanded = toasts.length > 0 && (hovered || focused || tapped);
  const paused = expanded || dragging || pageHidden;

  const measure = useCallback((id: number, height: number) => setHeights((current) => (current[id] === height ? current : { ...current, [id]: height })), []);
  const prune = useCallback(() => {
    const live = new Set(store.getSnapshot().map((item) => item.id));
    setHeights((current) => Object.fromEntries(Object.entries(current).filter(([id]) => live.has(Number(id)))));
  }, [store]);
  const toggleTap = useCallback(() => setTapped((open) => !open), []);

  /** Keyboard users land on the next toast; with none left they return to where they were before entering the stack. */
  const handOff = useCallback((leaving: HTMLElement, keyboard: boolean) => {
    const items = Array.from(listRef.current?.children ?? []) as HTMLElement[];
    const at = items.indexOf(leaving);
    const candidates = items.filter((item) => item !== leaving && !item.hasAttribute("inert"));
    const next = candidates.find((item) => items.indexOf(item) > at) ?? candidates[candidates.length - 1];
    const button = next?.querySelector<HTMLElement>("button");
    if (keyboard && button) button.focus();
    else if (keyboard && returnFocus.current?.isConnected) returnFocus.current.focus();
    else (document.activeElement as HTMLElement | null)?.blur();
  }, []);

  useEffect(() => {
    if (!hotkey) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!event.altKey || event.metaKey || event.ctrlKey || event.code !== "KeyT") return;
      const target = listRef.current?.querySelector<HTMLElement>(":scope > li:not([inert]) button");
      if (!target) return;
      event.preventDefault();
      // Browsers skip the focus ring after a modifier shortcut, so the hotkey asks for it and opens the stack itself.
      target.focus({ focusVisible: true } as FocusOptions);
      setFocused(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [hotkey]);

  useEffect(() => {
    if (!tapped) return;
    const onDown = (event: PointerEvent) => {
      if (!regionRef.current?.contains(event.target as Node)) setTapped(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [tapped]);

  const { targets, listHeight } = layoutStack(toasts, heights, expanded, visibleToasts);

  function onFocus(event: FocusEvent<HTMLElement>) {
    const from = event.relatedTarget;
    if (!(from instanceof Node) || !event.currentTarget.contains(from)) returnFocus.current = from instanceof HTMLElement ? from : null;
    // Only keyboard focus opens the stack; a mouse click on a button should not pin it open.
    if (focusVisible(event.target)) setFocused(true);
  }

  function onBlur(event: FocusEvent<HTMLElement>) {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  }

  return (
    <section ref={regionRef} className={[styles.viewport, className].filter(Boolean).join(" ")} aria-label={hotkey ? `${label} (Alt+T)` : label} aria-live="polite" aria-relevant="additions text" aria-atomic="false" onFocus={onFocus} onBlur={onBlur}>
      <ol
        ref={listRef}
        className={styles.list}
        style={{ height: listHeight }}
        data-expanded={expanded}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setHovered(true);
        }}
        onPointerMove={(event) => {
          if (event.pointerType === "mouse" && !hovered) setHovered(true);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") setHovered(false);
        }}
      >
        <AnimatePresence onExitComplete={prune}>
          {toasts.map((item, index) => {
            const target = targets[index];
            return target ? <ToastItem key={item.id} toast={item} target={target} expanded={expanded} front={index === 0} hidden={index >= visibleToasts} paused={paused} reduce={reduce} store={store} onMeasure={measure} onDragChange={setDragging} onTap={toggleTap} onHandOff={handOff} /> : null;
          })}
        </AnimatePresence>
      </ol>
    </section>
  );
}

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
