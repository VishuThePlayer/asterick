import { CircleAlert, X, type LucideIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Button } from "./Button";
import { IconButton } from "./IconButton";

const DEFAULT_DURATION_MS = 5000;

type Action = { label: string; icon?: LucideIcon; onClick: () => void };

export type ToastOptions = {
  message: string;
  /** Errors stay until dismissed. */
  tone?: "default" | "error";
  action?: Action;
  /** Smaller follow-up choices, such as a reason. */
  choices?: Action[];
  duration?: number;
  /** Off when something else owns the clock. */
  pauseOnHover?: boolean;
};

type Current = ToastOptions & { id: number };
export type ToastApi = { show: (options: ToastOptions) => number; dismiss: (id?: number) => void };

const ToastContext = createContext<ToastApi | null>(null);
const CurrentContext = createContext<Current | null>(null);

/** One toast at a time: a new one replaces the one on screen. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<Current | null>(null);
  const nextId = useRef(0);

  const show = useCallback((options: ToastOptions) => {
    nextId.current += 1;
    setCurrent({ ...options, id: nextId.current });
    return nextId.current;
  }, []);
  const dismiss = useCallback((id?: number) => setCurrent((now) => (id === undefined || now?.id === id ? null : now)), []);
  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext value={api}>
      <CurrentContext value={current}>{children}</CurrentContext>
    </ToastContext>
  );
}

export function useToast(): ToastApi {
  const api = use(ToastContext);
  if (!api) throw new Error("useToast needs a ToastProvider");
  return api;
}

/** Sits at the bottom centre of whatever positioned element it is placed in. */
export function ToastViewport() {
  const current = use(CurrentContext);
  const { dismiss } = useToast();
  return (
    <div className="toast-viewport">
      <AnimatePresence mode="wait">{current && <ToastCard key={current.id} toast={current} onDismiss={() => dismiss(current.id)} />}</AnimatePresence>
    </div>
  );
}

function ToastCard({ toast, onDismiss }: { toast: Current; onDismiss: () => void }) {
  const { tone = "default", duration = DEFAULT_DURATION_MS, pauseOnHover = true } = toast;
  const timed = tone !== "error";
  const [paused, setPaused] = useState(false);
  const started = useRef(Date.now());
  const remaining = useRef(duration);

  useEffect(() => {
    if (!timed || paused) return;
    started.current = Date.now();
    const timer = window.setTimeout(onDismiss, remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current -= Date.now() - started.current;
    };
  }, [timed, paused, onDismiss]);

  const run = (action: Action) => {
    action.onClick();
    onDismiss();
  };

  return (
    <motion.div
      className="toast"
      data-tone={tone}
      role={tone === "error" ? "alert" : "status"}
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 6 }}
      transition={{ duration: 0.18, ease: [0.165, 0.84, 0.44, 1] }}
      onMouseEnter={() => pauseOnHover && setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="toast-row">
        {tone === "error" && <CircleAlert className="toast-icon" aria-hidden="true" />}
        <span className="toast-message">{toast.message}</span>
        {toast.action && (
          <Button size="sm" variant="secondary" icon={toast.action.icon} onClick={() => run(toast.action as Action)}>
            {toast.action.label}
          </Button>
        )}
        {tone === "error" && <IconButton icon={X} label="Dismiss" size="sm" onClick={onDismiss} />}
      </div>
      {toast.choices && (
        <div className="toast-row toast-choices">
          {toast.choices.map((choice) => (
            <Button key={choice.label} size="sm" variant="ghost" onClick={() => run(choice)}>
              {choice.label}
            </Button>
          ))}
        </div>
      )}
      {timed && <span className="toast-timer" data-paused={paused} style={{ animationDuration: `${duration}ms` }} aria-hidden="true" />}
    </motion.div>
  );
}
