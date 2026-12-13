import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";

import { api, type AutomationItem, type AutopilotRow, type AutopilotStatus, type XAuthor } from "../../api";
import { Timeline, type TimelineEvent, type TimelineTally } from "../../kit/arc/Timeline";
import { Button, buttonClass } from "../../ui/Button";
import { SegmentedControl } from "../../ui/SegmentedControl";
import { Skeleton } from "../../ui/Skeleton";
import { StatusDot, type Status } from "../../ui/Status";
import { useAutopilot, useMe, useNow } from "../hooks";
import { StepTimeline } from "../StepTimeline";
import { asQuoted, draftPost, XPostCard } from "../XPostCard";
import { ScheduledActions } from "./Scheduled";
import { friendlyIds } from "../../modelNames";

/**
 * A state is a shape on the line and, when it is not the usual one, a word. "Posted" is the usual one: it is a grey
 * tick and no word. Only a failure and a draft that waits for him are coloured.
 */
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
/** The figures beside a day, in this order. */
const TALLY: [Filter, string][] = [["sent", "sent"], ["skipped", "skipped"], ["look", "failed"], ["dry", "dry run"]];

function useFeed() {
  return useQuery({ queryKey: ["autopilot-feed"], queryFn: api.autopilotFeed, refetchInterval: 30_000 });
}

/** Everything that was sent, scheduled, skipped or only rehearsed, by day, newest first; a row opens its posts and the work under them. */
export function Log() {
  const feed = useFeed();
  const me = useMe();
  const now = useNow(60_000);
  const scheduledUrl = useAutopilot().data?.x_scheduled_url ?? "https://x.com/compose/post/unsent/scheduled";
  const [filter, setFilter] = useState<Filter>("all");
  const [all, setAll] = useState(false);
  const items = feed.data ?? [];
  const matching = filter === "all" ? items : items.filter((item) => groupOf(item.row) === filter);
  const shown = all ? matching : matching.slice(0, FIRST_ROWS);
  const groups = new Map(matching.map((item) => [String(item.row.id), groupOf(item.row)]));
  /** What a day came to, from all of its rows that match the filter, not only the ones shown yet. */
  const tally = (ids: string[]): TimelineTally[] => {
    const first = ids[0] ? matching.find((item) => String(item.row.id) === ids[0]) : undefined;
    const day = first ? new Date(first.row.acted_at).toDateString() : "";
    const ofDay = matching.filter((item) => new Date(item.row.acted_at).toDateString() === day);
    const count = (group: Filter) => ofDay.filter((item) => groups.get(String(item.row.id)) === group).length;
    return TALLY.map(([group, label]) => ({ key: group, value: count(group), label }));
  };

  return (
    <>
      <div className="x-toolbar">
        <SegmentedControl
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All" },
            { value: "sent", label: "Sent" },
            { value: "skipped", label: "Skipped" },
            { value: "look", label: "Failed" },
            { value: "dry", label: "Dry run" },
          ]}
        />
      </div>
      {feed.error && !feed.data && (
        <p className="error x-error-line">
          The log could not load: {feed.error.message}
          <Button size="sm" onClick={() => void feed.refetch()}>
            Try again
          </Button>
        </p>
      )}
      {feed.isLoading && (
        <div className="log-loading" aria-busy="true" aria-label="Loading">
          {[62, 48, 71, 55].map((width) => (
            <span key={width}>
              <Skeleton width="9rem" height={12} />
              <Skeleton width={`${width}%`} height={12} />
            </span>
          ))}
        </div>
      )}
      {shown.length > 0 && (
        // A new filter is a new list: nothing in it is "new", so nothing slides in or is announced.
        <Timeline key={filter} className="log" label="Log" now={now} tally={tally} events={shown.map((item) => logEvent(item, me, scheduledUrl))} />
      )}
      {matching.length > shown.length && (
        <div className="log-more">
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
function logEvent(item: AutomationItem, me: XAuthor, scheduledUrl: string): TimelineEvent {
  const { row } = item;
  const status = isDry(row) ? DRY : waitsForHim(row) ? WAITS : STATUS[row.status];
  const reply = row.mode === "reply";
  const what = reply ? `Reply to @${row.parent_handle ?? "someone"}` : row.mode === "quote" ? "Quote" : "Post";
  // A dry run's row says what would have gone out; a skip or a failure says why.
  const would = row.checks.find((check) => check.name === "dry_run")?.detail;
  const rawWhy = would ? would.charAt(0).toUpperCase() + would.slice(1) : row.status === "skipped" || row.status === "failed" ? (row.checks.find((check) => !check.passed)?.detail ?? row.detail) : null;
  const why = rawWhy ? friendlyIds(rawWhy) : rawWhy;
  // The usual outcome is not printed. A scheduled post says when it goes out.
  const word = row.status === "posted" && status === STATUS.posted ? null : row.status === "scheduled" && row.scheduled_for ? `Scheduled for ${when(row.scheduled_for)}` : status.label;
  const tone = status.mark === "failed" ? "danger" : status.mark === "needs-you" ? "attention" : "neutral";

  return {
    id: String(row.id),
    at: row.acted_at,
    tone,
    marker: (
      <span className="log-mark" title={status.title}>
        <StatusDot status={status.mark} />
      </span>
    ),
    announce: `${status.label}: ${what}`,
    content: (
      <span className="log-line" data-quiet={status === DRY || (row.status === "skipped" && status !== WAITS) || undefined}>
        <span className="log-what truncate">{what}</span>
        <span className="log-text truncate" title={(why ?? row.text) || undefined}>
          {word ? (
            <span className="log-state" data-tone={tone} title={status.title}>
              {word}
            </span>
          ) : (
            <span className="sr-only">{status.label}: </span>
          )}
          {why ?? row.text}
        </span>
        {row.actor === "you" && (
          <span className="log-by" title="You pressed Send or Schedule here">
            by you
          </span>
        )}
      </span>
    ),
    detail: () => <LogBody item={item} me={me} scheduledUrl={scheduledUrl} />,
  };
}

function LogBody({ item, me, scheduledUrl }: { item: AutomationItem; me: XAuthor; scheduledUrl: string }) {
  const { row, target, steps } = item;
  const reply = row.mode === "reply";
  // His post as X will show it: a quote carries its target inside; a reply sits under it.
  const own = item.sent ?? (row.text ? draftPost(me, row.text, row.mode === "quote" && target ? asQuoted(target) : null) : null);
  return (
    <div className="log-body">
      {(target || own) && (
        <div className="xp-convo">
          {target && (reply || !own) && <XPostCard post={target} thread={reply && own !== null} />}
          {own && <XPostCard post={own} draft={item.sent === null} label={LEFT[row.status]} />}
        </div>
      )}
      <StepTimeline steps={steps} verdict={isDry(row) ? "would have gone out" : VERDICT[row.status]} />
      {(row.post_id || row.status === "scheduled") && (
        <div className="log-foot">
          {row.post_id && (
            <a className={buttonClass({ size: "sm" })} href={`https://x.com/i/status/${row.post_id}`} target="_blank" rel="noreferrer">
              <span className="btn-content">
                Open on X <ArrowUpRight aria-hidden="true" />
              </span>
            </a>
          )}
          {row.status === "scheduled" && <ScheduledActions row={row} url={scheduledUrl} />}
        </div>
      )}
    </div>
  );
}
