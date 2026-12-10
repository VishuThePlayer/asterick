import { Check, X } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

/** The status vocabulary of the panel: a shape and a word per state, so colour is never the only signal. */
export type Status = 'needs-you' | 'working' | 'waiting' | 'idle' | 'paused' | 'done' | 'failed' | 'stopped';

export const STATUS_WORD: Record<Status, string> = { 'needs-you': 'Needs you', working: 'Working', waiting: 'Waiting', idle: 'Idle', paused: 'Paused', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

const DOT_CLASS: Record<Status, string> = { 'needs-you': 'status-needs-you', working: 'status-running', waiting: 'status-queued', idle: 'status-queued', paused: 'status-paused', done: '', failed: '', stopped: 'status-stopped' };

export function StatusDot({ status, dot }: { status: Status; /** Overrides the shape, e.g. for the connection chip. */ dot?: string | undefined }) {
  if (!dot && status === 'done') return <Check className="status-icon status-done" aria-hidden="true" />;
  if (!dot && status === 'failed') return <X className="status-icon status-failed" aria-hidden="true" />;
  return <span className={`status-dot ${dot ?? DOT_CLASS[status]}`} aria-hidden="true" />;
}

export function StatusChip({ status, label = STATUS_WORD[status], dot }: { status: Status; label?: string; dot?: string | undefined }) {
  return <span className="status-chip" data-status={status}><StatusDot status={status} dot={dot} /><span>{label}</span></span>;
}

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md'; loading?: boolean };

export function Button({ variant = 'secondary', size = 'sm', loading, children, ...rest }: ButtonProps) {
  return <button type="button" className={`btn btn-${variant} btn-${size}`} {...(loading ? { 'data-loading': '' } : {})} {...rest} disabled={rest.disabled || loading}>
    <span className="btn-content">{children}</span>
    {loading && <span className="btn-spinner spinner" aria-hidden="true" />}
  </button>;
}

export function IconButton({ label, tone, children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'title' | 'aria-label'> & { label: string; tone?: 'attention'; children: ReactNode }) {
  return <button type="button" className="icon-btn icon-btn-sm" title={label} aria-label={label} {...(tone ? { 'data-tone': tone } : {})} {...rest}>{children}</button>;
}
