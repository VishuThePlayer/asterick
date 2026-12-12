import type { ReactNode } from "react";

import { StatusDot, type Status } from "./Status";
import "./cards.css";

type Props = {
  name: string;
  status: Status;
  /** A few words beside the name: what it is doing now. */
  state: ReactNode;
  /** The control that changes what it may do. */
  control?: ReactNode;
  /** Counted work against a cap. */
  meter?: ReactNode;
  /** Quiet facts under the head: the next slot, the limits. */
  children?: ReactNode;
  /** Why it stopped itself, with the way to start it again. */
  alert?: ReactNode;
  /** A question the control asks before a risky change. */
  confirm?: ReactNode;
};

/**
 * One worker and what it may do: its state, its control, its count for the day. After affectui's Agent Monitor
 * row (MIT), in our own tokens.
 */
export function AgentCard({ name, status, state, control, meter, children, alert, confirm }: Props) {
  return (
    <section className="agent" aria-label={name} data-alert={alert ? "true" : undefined}>
      <div className="agent-head">
        <span className="agent-name">
          <StatusDot status={status} />
          <strong>{name}</strong>
          <span className="agent-state">{state}</span>
        </span>
        {control}
      </div>
      {(meter || children) && (
        <div className="agent-body">
          {meter}
          {children && <div className="agent-facts">{children}</div>}
        </div>
      )}
      {confirm}
      {alert && (
        <div className="agent-alert" role="status">
          {alert}
        </div>
      )}
    </section>
  );
}

/** "3 of 8 today" as ticks, one per unit of the cap; a plain count when the cap is unknown or large. */
export function CapMeter({ value, max, label }: { value: number | null; max: number | null; label: string }) {
  if (value === null) return <span className="cap-meter mono">{max === null ? `– ${label}` : `up to ${max} ${label}`}</span>;
  const ticks = max !== null && max > 0 && max <= 12;
  return (
    <span className="cap-meter" role="meter" aria-valuemin={0} aria-valuemax={max ?? undefined} aria-valuenow={value} aria-label={`${value}${max === null ? "" : ` of ${max}`} ${label}`}>
      <span className="cap-meter-text">
        <strong>{value}</strong>
        {max !== null && ` of ${max}`} {label}
      </span>
      {ticks && (
        <span className="cap-ticks" aria-hidden="true" data-full={value >= (max ?? 0) ? "true" : undefined}>
          {Array.from({ length: max ?? 0 }, (_, index) => (
            <i key={index} data-on={index < value ? "true" : undefined} />
          ))}
        </span>
      )}
    </span>
  );
}
