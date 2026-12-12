import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";

import { api, type AutomationItem, type AutopilotRow, type AutopilotStatus, type XAuthor } from "../../api";
import { ago } from "../../format";
import { Button, buttonClass } from "../../ui/Button";
import { EmptyState } from "../../ui/EmptyState";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { SkeletonList } from "../../ui/Skeleton";
import { StatusChip, type Status } from "../../ui/Status";
import { useToast } from "../../ui/Toast";
import { useAutopilot, useMe } from "../hooks";
import { StepTimeline } from "../StepTimeline";
import { asQuoted, draftPost, XPostCard } from "../XPostCard";

/** A state is a shape and a word. Only a failure and a draft that waits for him are coloured. */
const STATUS: Record<AutopilotStatus, { label: string; mark: Status; title: string }> = {
  scheduling: { label: "Putting on X", mark: "running", title: "Comma is setting it up on X" },
  scheduled: { label: "Scheduled", mark: "queued", title: "X holds it and will publish it at its time" },
  sending: { label: "Sending", mark: "running", title: "Comma is pressing the button" },
  sent: { label: "Sent", mark: "done", title: "Sent; Asterick is looking for it on your profile" },
  posted: { label: "Posted", mark: "done", title: "Found on your profile" },
  missing: { label: "Deleted or cancelled", mark: "failed", title: "It was not on X after its time" },
  unverified: { label: "Never turned up", mark: "failed", title: "It never showed on your profile" },
  failed: { label: "Failed", mark: "failed", title: "The press did not work" },
  skipped: { label: "Skipped", mark: "stopped", title: "It failed a check, so nothing was sent" },
};
const DRY = { label: "Dry run", mark: "unknown" as Status, title: "Dry run: nothing reached X. This is what would have happened." };
const WAITS = { label: "Waits for you", mark: "needs-you" as Status, title: "Draft mode: it passed every check and waits for your Send on Today" };

type Filter = "all" | "sent" | "skipped" | "look" | "dry";
const GROUP: Record<AutopilotStatus, Exclude<Filter, "all" | "dry">> = {
  scheduling: "sent", scheduled: "sent", sending: "sent", sent: "sent", posted: "sent",
  skipped: "skipped", failed: "look", missing: "look", unverified: "look",
};
/** What the round that passed led to, for its chip. */
const VERDICT: Record<AutopilotStatus, string> = {
  scheduling: "scheduled", scheduled: "scheduled", sending: "sent", sent: "sent", posted: "sent",
  missing: "sent", unverified: "sent", failed: "passed", skipped: "passed",
};
/** What stands on the card where a time would be, when the post is not on X to read yet. */
const LEFT: Partial<Record<AutopilotStatus, string>> = { sending: "Sent", sent: "Sent", posted: "Sent", unverified: "Sent", scheduled: "Scheduled", scheduling: "Scheduled" };

export const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** How many rows the log shows before "Show all". */
const FIRST_ROWS = 12;

const hasCheck = (row: AutopilotRow, name: string) => row.checks.some((check) => check.name === name);
/** A press the dry run skipped: logged as skipped with a `dry_run` check. */
const isDry = (row: AutopilotRow) => hasCheck(row, "dry_run");
const waitsForHim = (row: AutopilotRow) => row.status === "skipped" && hasCheck(row, "approval");
const groupOf = (row: AutopilotRow): Exclude<Filter, "all"> => (isDry(row) ? "dry" : GROUP[row.status]);

function useFeed() {
  return useQuery({ queryKey: ["autopilot-feed"], queryFn: api.autopilotFeed, refetchInterval: 30_000 });
}

/** What X holds for later: each post with its time, the way to cancel it there, and the way to say it was. */
export function Scheduled() {
  const { data, error, isLoading } = useAutopilot();
  if (isLoading) return <SkeletonList rows={1} height={56} />;
  if (!data) return error ? <p className="error">{error.message}</p> : null;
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
    <ul className="sched-list">
      {data.scheduled.map((row) => (
        <li key={row.id} className="sched-row">
          <span className="sched-when">
            {row.scheduled_for ? when(row.scheduled_for) : "time not known"}
          </span>
          <p className="sched-text">{row.text}</p>
          <ScheduledActions row={row} url={data.x_scheduled_url} />
        </li>
      ))}
    </ul>
  );
}

/** A post waiting on X's scheduled list: cancel it there, then say so here. */
function ScheduledActions({ row, url }: { row: AutopilotRow; url: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const deleted = useMutation({
    mutationFn: () => api.autopilotCancelled(row.id),
    onSuccess: () => Promise.all([queryClient.invalidateQueries({ queryKey: ["autopilot-feed"] }), queryClient.invalidateQueries({ queryKey: ["autopilot"] })]),
    onError: (failure) => toast.show({ message: failure.message, tone: "error" }),
  });
  return (
    <span className="sched-actions">
      <a className={buttonClass({ size: "sm", variant: "ghost" })} href={url} target="_blank" rel="noreferrer">
        Cancel on X <ArrowUpRight aria-hidden="true" />
      </a>
      <Button size="sm" variant="ghost" loading={deleted.isPending} title="Tell Asterick you cancelled it on X, so it stops waiting for it" onClick={() => deleted.mutate()}>
        I cancelled it
      </Button>
    </span>
  );
}

/** Everything that was sent, scheduled, skipped or only rehearsed, newest first; a row opens its posts and the work under them. */
export function Log() {
  const feed = useFeed();
  const me = useMe();
  const scheduledUrl = useAutopilot().data?.x_scheduled_url ?? "https://x.com/compose/post/unsent/scheduled";
  const [filter, setFilter] = useState<Filter>("all");
  const [all, setAll] = useState(false);
  const items = feed.data ?? [];
  const of = (group: Filter) => (group === "all" ? items : items.filter((item) => groupOf(item.row) === group));
  const today = new Date().toDateString();
  const todays = (group: Filter) => of(group).filter((item) => new Date(item.row.acted_at).toDateString() === today).length;
  const matching = of(filter);
  const shown = all ? matching : matching.slice(0, FIRST_ROWS);

  return (
    <>
      <div className="x-toolbar">
        <SegmentedControl
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All", count: todays("all") },
            { value: "sent", label: "Sent", count: todays("sent") },
            { value: "skipped", label: "Skipped", count: todays("skipped") },
            { value: "look", label: "Failed", count: todays("look") },
            { value: "dry", label: "Dry run", count: todays("dry") },
          ]}
        />
        <span className="x-sub-note">the counts are today's</span>
      </div>
      {feed.error && (
        <EmptyState title="The log could not load" action={<Button onClick={() => void feed.refetch()}>Try again</Button>}>
          {feed.error.message}
        </EmptyState>
      )}
      {feed.isLoading && <SkeletonList rows={4} height={40} />}
      {shown.length > 0 && (
        <ul className="log-list">
          {shown.map((item) => (
            <LogRow key={item.row.id} item={item} me={me} scheduledUrl={scheduledUrl} />
          ))}
        </ul>
      )}
      {matching.length > shown.length && (
        <div>
          <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
            Show all {matching.length}
          </Button>
        </div>
      )}
      {feed.data && shown.length === 0 && (
        <p className="quiet">
          {items.length === 0
            ? "Nothing yet. The first pass runs a few minutes after the server starts."
            : filter === "dry"
              ? "No dry-run rows. They appear when dry_run is on in asterick.toml: each is a press that was skipped on purpose."
              : "Nothing here."}
        </p>
      )}
    </>
  );
}

/** One thing that was done or decided: a line that opens to the posts as X shows them and the steps behind it. */
function LogRow({ item, me, scheduledUrl }: { item: AutomationItem; me: XAuthor; scheduledUrl: string }) {
  const { row, target, steps } = item;
  const [open, setOpen] = useState(false);
  const status = isDry(row) ? DRY : waitsForHim(row) ? WAITS : STATUS[row.status];
  const reply = row.mode === "reply";
  // His post as X will show it: a quote carries its target inside; a reply sits under it.
  const own = item.sent ?? (row.text ? draftPost(me, row.text, row.mode === "quote" && target ? asQuoted(target) : null) : null);
  // A dry run's row says what would have gone out; a skip or a failure says why.
  const would = row.checks.find((check) => check.name === "dry_run")?.detail;
  const why = would ? would.charAt(0).toUpperCase() + would.slice(1) : row.status === "skipped" || row.status === "failed" ? (row.checks.find((check) => !check.passed)?.detail ?? row.detail) : null;

  return (
    <li className="log-row" data-group={groupOf(row)}>
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="log-line">
          <span className="mono log-time">{row.scheduled_for && row.status === "scheduled" ? `for ${when(row.scheduled_for)}` : ago(row.acted_at)}</span>
          <span title={status.title}>
            <StatusChip status={status.mark} label={status.label} />
          </span>
          <span className="log-what">{reply ? `Reply to @${row.parent_handle ?? "someone"}` : row.mode === "quote" ? "Quote" : "Post"}</span>
          <span className="log-text truncate">{why ?? row.text}</span>
          {row.actor === "you" && (
            <span className="log-by" title="You pressed Send or Schedule here">
              by you
            </span>
          )}
        </summary>
        {open && (
          <div className="log-body">
            {(target || own) && (
              <div className="xp-convo">
                {target && (reply || !own) && <XPostCard post={target} thread={reply && own !== null} />}
                {own && <XPostCard post={own} draft={item.sent === null} label={LEFT[row.status]} />}
              </div>
            )}
            <StepTimeline steps={steps} verdict={isDry(row) ? "would have gone out" : VERDICT[row.status]} />
            <div className="sg-option-foot">
              {row.post_id && (
                <a className={buttonClass({ size: "sm", variant: "ghost" })} href={`https://x.com/i/status/${row.post_id}`} target="_blank" rel="noreferrer">
                  Open on X <ArrowUpRight aria-hidden="true" />
                </a>
              )}
              {row.status === "scheduled" && <ScheduledActions row={row} url={scheduledUrl} />}
            </div>
          </div>
        )}
      </details>
    </li>
  );
}
