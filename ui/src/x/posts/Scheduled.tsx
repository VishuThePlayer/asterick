import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";

import { api, type AutopilotRow } from "../../api";
import { ExpandableText } from "../../kit/arc/ExpandableText";
import { Timeline } from "../../kit/arc/Timeline";
import { Button, buttonClass } from "../../ui/Button";
import { Skeleton } from "../../ui/Skeleton";
import { StatusDot } from "../../ui/Status";
import { useToast } from "../../ui/Toast";
import { useAutopilot, useNow } from "../hooks";

const DAY = 86_400_000;
const clock = (date: Date) => date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const startOfDay = (stamp: number) => new Date(stamp).setHours(0, 0, 0, 0);

/** "Today 09:36", "Tomorrow 09:36", then "Wed 16 Dec, 09:36": the day in words while it is near. */
function slot(iso: string, now: number): string {
  const date = new Date(iso);
  const days = Math.round((startOfDay(date.getTime()) - startOfDay(now)) / DAY);
  const day = days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday" : `${date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })},`;
  return `${day} ${clock(date)}`;
}

/** "in 18 min", "in 5 h", "in 3 days": how long until X publishes it. */
function until(iso: string, now: number): string {
  const minutes = Math.round((new Date(iso).getTime() - now) / 60_000);
  if (minutes < 1) return "in under a minute";
  if (minutes < 60) return `in ${minutes} min`;
  if (minutes < 24 * 60) return `in ${Math.round(minutes / 60)} h`;
  const days = Math.round((startOfDay(new Date(iso).getTime()) - startOfDay(now)) / DAY);
  return days === 1 ? "in 1 day" : `in ${days} days`;
}

/** What X holds for later, soonest first: when each goes out, its words, the way to cancel it there and the way to say it was. */
export function Scheduled() {
  const { data, error, isLoading, refetch } = useAutopilot();
  const now = useNow(60_000);
  if (isLoading) {
    return (
      <div className="sched-loading" aria-busy="true" aria-label="Loading">
        <Skeleton width="9rem" height={16} />
        <Skeleton height={16} />
      </div>
    );
  }
  if (!data) {
    return error ? (
      <p className="error x-error-line">
        The scheduled posts could not load: {error.message}
        <Button size="sm" onClick={() => void refetch()}>
          Try again
        </Button>
      </p>
    ) : null;
  }
  if (data.scheduled.length === 0) {
    return (
      <p className="quiet">
        Nothing is scheduled.{" "}
        <a className="link" href={data.x_scheduled_url} target="_blank" rel="noreferrer">
          X's own scheduled list <ArrowUpRight aria-hidden="true" style={{ width: 12, height: 12, verticalAlign: -1 }} />
        </a>
      </p>
    );
  }
  return (
    <Timeline
      className="sched"
      label="Scheduled on X"
      now={now}
      order="oldest"
      days={false}
      time={false}
      events={data.scheduled.map((row) => {
        const late = row.scheduled_for !== null && new Date(row.scheduled_for).getTime() < now;
        return {
          id: String(row.id),
          at: row.scheduled_for ?? row.acted_at,
          marker: <StatusDot status="queued" />,
          announce: row.scheduled_for ? `Scheduled for ${slot(row.scheduled_for, now)}` : "Scheduled",
          content: (
            <div className="sched-row">
              <p className="sched-when">
                <strong>{row.scheduled_for ? slot(row.scheduled_for, now) : "Time not known"}</strong>
                {row.scheduled_for && <span title="X publishes it; Asterick then looks for it on your profile">{late ? "X should have sent it" : until(row.scheduled_for, now)}</span>}
              </p>
              <ExpandableText lines={3} className="sched-text" moreLabel="Read it all" lessLabel="Show less">
                {row.text}
              </ExpandableText>
            </div>
          ),
          actions: <ScheduledActions row={row} url={data.x_scheduled_url} />,
        };
      })}
    />
  );
}

/** A post waiting on X's scheduled list: cancel it there, then say so here. */
export function ScheduledActions({ row, url }: { row: AutopilotRow; url: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const deleted = useMutation({
    mutationFn: () => api.autopilotCancelled(row.id),
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: ["autopilot-feed"] }), queryClient.invalidateQueries({ queryKey: ["autopilot"] })]),
    onError: (failure) => toast.show({ message: failure.message, tone: "error" }),
  });
  return (
    <span className="sched-actions">
      <a className={buttonClass({ size: "sm", variant: "ghost" })} href={url} target="_blank" rel="noreferrer" title="Opens X's scheduled list, where a post is cancelled">
        <span className="btn-content">
          Cancel on X <ArrowUpRight aria-hidden="true" />
        </span>
      </a>
      <Button size="sm" variant="ghost" loading={deleted.isPending} title="Tell Asterick you cancelled it on X, so it stops waiting for it" onClick={() => deleted.mutate()}>
        I cancelled it
      </Button>
    </span>
  );
}
