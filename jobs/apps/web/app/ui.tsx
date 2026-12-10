'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

/** A cross-view action requested from the command palette. `n` makes each request unique. */
export type Intent = { name: 'new-chat' | 'find-jobs'; n: number } | null;

export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/* ---------- icons (decorative, always aria-hidden) ---------- */
const ICONS = {
  chat: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z',
  jobs: 'M3 8h18v11H3zM9 8V5h6v3',
  tracker: 'M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z',
  runs: 'M4 5h16v14H4zM7 9l3 3-3 3M12 15h5',
  profile: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 4v6M8 14v6',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  memory: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h6',
  down: 'M12 5v14M6 13l6 6 6-6',
  upload: 'M12 16V4M6 10l6-6 6 6M4 20h16',
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  send: 'M5 12h14M13 6l6 6-6 6',
  stop: 'M7 7h10v10H7z',
  inbox: 'M4 13l3-8h10l3 8v6H4zM4 13h5l1 3h4l1-3h5',
  offline: 'M12 9v4M12 17h.01M10.3 3.9 2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
} as const;
export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={ICONS[name]} /></svg>;
}

export const Spinner = () => <span className="spinner" aria-hidden="true" />;

/* ---------- status pills ---------- */
export type Tone = 'neutral' | 'accent' | 'info' | 'warning' | 'success' | 'danger';
const TONES: Record<string, Tone> = {
  NEW: 'neutral', SAVED: 'neutral', APPLYING: 'accent', APPLIED: 'info', INTERVIEW: 'warning', OFFER: 'success', REJECTED: 'danger', SKIPPED: 'danger',
  queued: 'neutral', running: 'accent', waiting: 'warning', done: 'success', failed: 'danger', stopped: 'neutral',
  apply: 'success', stretch: 'warning', skip: 'danger',
};
export const toneOf = (status: string): Tone => TONES[status] ?? 'neutral';
const MUTED = new Set(['REJECTED', 'SKIPPED', 'skip']);
export const pillClass = (status: string, extra = '') => `pill tone-${toneOf(status)}${MUTED.has(status) ? ' muted-tone' : ''}${extra ? ` ${extra}` : ''}`;

export function Pill({ status, children, live = false, dot = true }: { status: string; children?: ReactNode; live?: boolean; dot?: boolean }) {
  return <span className={pillClass(status, `${live ? 'live' : ''}${dot ? '' : ' nodot'}`.trim())}>{children ?? status}</span>;
}

/* ---------- inline confirm: "Remove" -> "Remove? Yes / No" (no browser dialogs) ---------- */
export function ConfirmAction({ label, aria, onConfirm, className = '' }: { label: string; aria: string; onConfirm: () => void | Promise<void>; className?: string }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!asking) return <button type="button" className={`btn ghost sm danger ${className}`.trim()} aria-label={aria} onClick={event => { event.stopPropagation(); setAsking(true); }}>{label}</button>;
  return <span className="confirm" role="group" aria-label={`${aria}?`} onClick={event => event.stopPropagation()}>
    <span className="confirm-q">{label}?</span>
    <button type="button" className="btn ghost sm danger" disabled={busy} onClick={() => { setBusy(true); void Promise.resolve(onConfirm()).finally(() => { setBusy(false); setAsking(false); }); }}>Yes</button>
    <button type="button" className="btn ghost sm" disabled={busy} autoFocus onClick={() => setAsking(false)}>No</button>
  </span>;
}

/* ---------- empty state ---------- */
export function EmptyState({ icon, title, children, action, compact = false }: { icon: IconName; title: string; children?: ReactNode; action?: ReactNode; compact?: boolean }) {
  return <div className={compact ? 'empty compact' : 'empty'}>
    <div className="empty-inner">
      <span className="empty-icon"><Icon name={icon} size={18} /></span>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  </div>;
}

/* ---------- underline filter tabs ---------- */
export function FilterTabs({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: Array<{ value: string; label: string; count?: number }> }) {
  return <div className="tabs" role="group" aria-label={label}>
    {options.map(option => <button key={option.value} type="button" className={option.value === value ? 'tab active' : 'tab'} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
      {option.label}{option.count !== undefined && <span className="tab-count">{option.count}</span>}
    </button>)}
  </div>;
}

/* ---------- toasts ---------- */
type ToastKind = 'success' | 'error' | 'info';
type ToastItem = { id: number; kind: ToastKind; message: string };
type Notify = (kind: ToastKind, message: string) => void;
const ToastContext = createContext<Notify>(() => undefined);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(0);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    setItems(list => list.filter(item => item.id !== id));
  }, []);
  const notify = useCallback<Notify>((kind, message) => {
    const id = ++nextId.current;
    setItems(list => [...list.slice(-3), { id, kind, message }]);
    timers.current.set(id, setTimeout(() => dismiss(id), kind === 'error' ? 8000 : 4000));
  }, [dismiss]);
  useEffect(() => {
    const active = timers.current;
    return () => active.forEach(timer => clearTimeout(timer));
  }, []);

  return <ToastContext.Provider value={notify}>
    {children}
    <div className="toasts" role="region" aria-label="Notifications">
      {items.map(item => <div key={item.id} className={`toast ${item.kind}`} role={item.kind === 'error' ? 'alert' : 'status'}>
        <span className="toast-text">{item.message}</span>
        <button type="button" className="icon-btn" aria-label="Dismiss notification" onClick={() => dismiss(item.id)}><Icon name="close" size={14} /></button>
      </div>)}
    </div>
  </ToastContext.Provider>;
}
