import type { ReactNode } from "react";

import "./cards.css";

type Props = {
  name: string;
  /** A few words beside the name: what it does now. */
  state: ReactNode;
  /** The control that changes what it may do. */
  control?: ReactNode;
  /** Counted work against a cap, beside the control. */
  meter?: ReactNode;
  /** Quiet facts under the line. The first is always shown; the rest wait for the pointer or the keyboard. */
  children?: ReactNode;
  /** Why it stopped itself, with the way to start it again. */
  alert?: ReactNode;
  /** A question the control asks before a risky change. */
  confirm?: ReactNode;
};

/**
 * One worker and what it may do, as a line of text with one control: its name and state, its count for the day,
 * its mode. No box.
 */
export function AgentCard({ name, state, control, meter, children, alert, confirm }: Props) {
  return (
    <section className="agent" aria-label={name}>
      <div className="agent-head">
        <span className="agent-name">
          <strong>{name}</strong>
          <span className="agent-state">{state}</span>
        </span>
        <span className="agent-control">
          {meter}
          {control}
        </span>
      </div>
      {children && <div className="agent-body agent-facts">{children}</div>}
      {confirm}
      {alert && (
        <div className="agent-alert" role="status">
          {alert}
        </div>
      )}
    </section>
  );
}

/** "3 of 8 today". The number turns amber when the cap is reached. */
export function CapMeter({ value, max, label }: { value: number | null; max: number | null; label: string }) {
  if (value === null) return <span className="cap-meter">{max === null ? "" : `up to ${max} ${label}`}</span>;
  return (
    <span
      className="cap-meter"
      role="meter"
      aria-valuemin={0}
      aria-valuemax={max ?? undefined}
      aria-valuenow={value}
      aria-label={`${value}${max === null ? "" : ` of ${max}`} ${label}`}
      data-full={max !== null && value >= max ? "true" : undefined}
    >
      <span className="cap-meter-text">
        <strong>{value}</strong>
        {max !== null && ` of ${max}`} {label}
      </span>
    </span>
  );
}
