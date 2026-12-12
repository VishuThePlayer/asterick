import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";

import { api, type Autopilot, type AutopilotChannel, type AutopilotRow, type AutopilotStatus, type AutomationItem, type XAuthor } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { ago } from "../format";
import { Button, buttonClass } from "../ui/Button";
import { Chip, type ChipTone } from "../ui/Chip";
import { SegmentedControl } from "../ui/SegmentedControl";
import { SkeletonList } from "../ui/Skeleton";
import { Switch } from "../ui/Switch";
import { useToast } from "../ui/Toast";
import { Tooltip } from "../ui/Tooltip";
import { useAuthors, useAutopilot, useMe, useSearches } from "./hooks";
import { StepTimeline } from "./StepTimeline";
import { asQuoted, draftPost, XPostCard } from "./XPostCard";

const STATUS: Record<AutopilotStatus, { label: string; tone: ChipTone; title: string }> = {
  scheduling: { label: "Putting on X", tone: "info", title: "Comma is setting it up on X" },
  scheduled: { label: "Scheduled on X", tone: "accent-soft", title: "X holds it and will publish it at its time" },
  sending: { label: "Sending", tone: "info", title: "Comma is pressing the button" },
  sent: { label: "Sent", tone: "accent-soft", title: "Sent; Asterick is looking for it on your profile" },
  posted: { label: "Posted", tone: "accent", title: "Found on your profile" },
  missing: { label: "Deleted or cancelled", tone: "danger", title: "It was not on X after its time. A strong no for the learner." },
  unverified: { label: "Never turned up", tone: "danger", title: "It never showed on your profile" },
  failed: { label: "Failed", tone: "danger", title: "The press did not work" },
  skipped: { label: "Skipped", tone: "muted", title: "It failed a check, so autopilot did not send it" },
};

type Filter = "all" | "sent" | "skipped" | "look";
const GROUP: Record<AutopilotStatus, Exclude<Filter, "all">> = {
  scheduling: "sent",
  scheduled: "sent",
  sending: "sent",
  sent: "sent",
  posted: "sent",
  skipped: "skipped",
  failed: "look",
  missing: "look",
  unverified: "look",
};
/** What the round that passed led to, for its chip. */
const VERDICT: Record<AutopilotStatus, string> = {
  scheduling: "scheduled",
  scheduled: "scheduled",
  sending: "sent",
  sent: "sent",
  posted: "sent",
  missing: "sent",
  unverified: "sent",
  failed: "passed",
  skipped: "passed",
};

/** What stands on the card where a time would be, when the post is not on X to read yet. */
const LEFT: Partial<Record<AutopilotStatus, string>> = { sending: "Sent", sent: "Sent", posted: "Sent", unverified: "Sent", scheduled: "Scheduled", scheduling: "Scheduled" };

const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Everything autopilot did or decided, each with its post and the work under it. */
export function Automation() {
  const feed = useQuery({ queryKey: ["autopilot-feed"], queryFn: api.autopilotFeed, refetchInterval: 30_000 });
  const me = useMe();
  const [filter, setFilter] = useState<Filter>("all");
  const items = feed.data ?? [];
  const of = (group: Filter) => (group === "all" ? items : items.filter((item) => GROUP[item.row.status] === group));
  const today = new Date().toDateString();
  const todays = (group: Filter) => of(group).filter((item) => new Date(item.row.acted_at).toDateString() === today).length;

  return (
    <ScrollPage>
      <AutopilotTop />
      <SegmentedControl
        label="Show"
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: "All", count: todays("all") },
          { value: "sent", label: "Sent", count: todays("sent") },
          { value: "skipped", label: "Skipped", count: todays("skipped") },
          { value: "look", label: "Failed", count: todays("look") },
        ]}
      />
      {feed.error && <p className="error">{feed.error.message}</p>}
      {feed.isLoading && <SkeletonList rows={2} height={260} />}
      <ul className="sg-list">
        {of(filter).map((item) => (
          <AutomationRow key={item.row.id} item={item} me={me} />
        ))}
      </ul>
      {feed.data && of(filter).length === 0 && (
        <p className="quiet">{items.length === 0 ? "Nothing yet. The first pass runs a few minutes after the server starts." : "Nothing here."}</p>
      )}
    </ScrollPage>
  );
}

/** What each channel may do, in plain words, for its chip's tooltip. */
function channelTip(channel: AutopilotChannel, data: Autopilot): string {
  const { posts, replies } = data.settings;
  if (channel.channel === "replies") {
    return `Replies: at most ${replies.per_hour} an hour, ${replies.min_gap_minutes} min apart, ${replies.window_start}-${replies.window_end}, only under posts younger than ${replies.max_age_minutes} min. Safety checks and a second reader must pass.`;
  }
  const perDay = data.posts_gate.mode === "interim" ? posts.interim_per_day : posts.per_day;
  const how = posts.press === "post" ? "then it goes out at once" : `then it is scheduled on X at least ${posts.lead_minutes} min ahead`;
  const next = data.posts_next_slot ? ` Next free slot: ${when(data.posts_next_slot)}.` : "";
  const projects = `Project posts: at most ${posts.project_per_day} a day, ${posts.project_gap_minutes} min apart, only what clears the strict editor. `;
  return `${projects}Other posts: at most ${perDay} a day, ${posts.min_gap_hours} h apart, ${posts.window_start}-${posts.window_end}. A draft waits ${posts.hold_minutes} min in Suggestions first, ${how}. ${data.posts_gate.detail}${next}`;
}

/** "up to 12/h", "up to 1/day": the limit in force, for the chip itself. */
function channelLimit(channel: AutopilotChannel, data: Autopilot): string {
  if (channel.channel === "replies") return `up to ${data.settings.replies.per_hour}/h`;
  const perDay = data.posts_gate.mode === "interim" ? data.settings.posts.interim_per_day : data.settings.posts.per_day;
  return `up to ${perDay}/day`;
}

/** One row: a chip per channel with its switch, and the reading chip. A pause turns its chip orange with Resume. */
function AutopilotTop() {
  const { data, error } = useAutopilot();
  const reading = useAuthors().data;
  const searches = useSearches().data;
  const feed = useQuery({ queryKey: ["ship-log"], queryFn: api.shipLog, refetchInterval: 60_000 }).data?.feed;
  const queryClient = useQueryClient();
  const toast = useToast();
  const act = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["autopilot"] }),
    onError: (failure) => toast.show({ message: failure.message, tone: "error" }),
  });
  if (!data) return error ? <p className="error">{error.message}</p> : <SkeletonList rows={1} height={40} />;
  const onAct = (action: () => Promise<unknown>) => act.mutate(action);
  const loop = reading?.reply_loop;
  const accounts = reading?.authors.filter((author) => author.status === "active").length ?? 0;
  const searchCount = searches?.searches.filter((search) => !search.paused).length ?? 0;
  const by = loop?.fresh_by_source;
  const loopPaused = loop !== undefined && (!loop.on || loop.pause.state !== "running");
  const readingText = !loop
    ? "Reading X"
    : !loop.on
      ? "Reading X · off"
      : loop.pause.state === "until"
        ? `Reading X · paused until ${new Date(loop.pause.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : loop.pause.state === "until_resumed"
          ? "Reading X · paused: X showed its login page"
          : `Reading X · ${loop.cadence_minutes} min · ${accounts} accounts${searchCount > 0 ? ` · ${searchCount} searches` : ""}`;

  return (
    <div className="ap-bar" role="group" aria-label="Autopilot">
      <ChannelChip channel={data.replies} limit={channelLimit(data.replies, data)} tip={channelTip(data.replies, data)} onAct={onAct} />
      <ChannelChip channel={data.posts} limit={channelLimit(data.posts, data)} tip={channelTip(data.posts, data)} onAct={onAct} />
      <Tooltip label={loop ? `Watched accounts and saved searches are read, ${loop.window}. ${loop.reads.total} reads today of ${loop.read_limit}, searches included.` : "How often X is read"}>
        <Link className="ap-chip" data-tone={loopPaused ? "attention" : undefined} to="/x/setup#accounts">
          {readingText}
        </Link>
      </Tooltip>
      {by && (
        <Tooltip label="Fresh original posts first seen per hour over the last six hours (under 30 minutes old when seen), by where they came from: watched accounts, saved searches, and his home timeline.">
          <Link className="ap-chip" to="/x/setup#accounts">
            Fresh/h · watched {by.watched.toFixed(1)} · search {by.search.toFixed(1)} · feed {by.feed.toFixed(1)}
          </Link>
        </Tooltip>
      )}
      {data.low_reach.read > 0 && (
        <Tooltip label="Autopilot replies that had under 5 views an hour after they went out, of those read then (last 14 days). If it passes 40% over 20 replies, pause replies.">
          <span className="ap-chip" data-tone={data.low_reach.read >= 20 && data.low_reach.low / data.low_reach.read > 0.4 ? "attention" : undefined}>
            Under 5 views at 1 h · {data.low_reach.low} of {data.low_reach.read}
          </span>
        </Tooltip>
      )}
      {feed && (
        <Tooltip label="His home timeline, read for the format library. It gives way to the reply loop and his profile, and slows down after a wall.">
          <span className="ap-chip" data-tone={feed.includes("slowed") ? "attention" : undefined}>
            {feed}
          </span>
        </Tooltip>
      )}
      {data.scheduled.length > 0 && (
        <a className="ap-chip" href={data.x_scheduled_url} target="_blank" rel="noreferrer">
          {data.scheduled.length} on X's scheduled list <ArrowUpRight aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

function ChannelChip({ channel, limit, tip, onAct }: { channel: AutopilotChannel; limit: string; tip: string; onAct: (action: () => Promise<unknown>) => void }) {
  const name = channel.channel === "posts" ? "Posts" : "Replies";
  const state = !channel.configured ? "Removed" : channel.paused ? "Paused" : channel.off ? "Off" : "On";
  return (
    <div className="ap-chip" data-tone={channel.paused ? "attention" : undefined}>
      <Switch checked={channel.configured && !channel.off} label={`${name} autopilot`} onChange={(on) => onAct(() => api.switchAutopilot(channel.channel, on))} />
      <Tooltip label={channel.paused ? `${tip} Paused itself: ${channel.paused}` : tip}>
        <span className="ap-chip-text" tabIndex={0}>
          <strong>{name}</strong>
          {state === "On" ? "" : ` ${state}`} · {limit}
        </span>
      </Tooltip>
      {channel.paused && (
        <Button size="sm" onClick={() => onAct(() => api.resumeAutopilot(channel.channel))}>
          Resume
        </Button>
      )}
    </div>
  );
}

/** One thing autopilot did or decided: the head line, the posts as X shows them, and the work under them. */
function AutomationRow({ item, me }: { item: AutomationItem; me: XAuthor }) {
  const { row, target, steps } = item;
  const status = STATUS[row.status];
  const reply = row.mode === "reply";
  // His post as X will show it: a quote carries its target inside; a reply sits under it.
  const own = item.sent ?? (row.text ? draftPost(me, row.text, row.mode === "quote" && target ? asQuoted(target) : null) : null);

  return (
    <li className="sg-item">
      <div className="sg-head">
        <Chip tone={status.tone} title={status.title}>
          {status.label}
        </Chip>
        <span className="mono">
          {reply ? `reply to @${row.parent_handle ?? "someone"}` : row.mode} · {row.scheduled_for && row.status === "scheduled" ? `for ${when(row.scheduled_for)}` : ago(row.acted_at)}
        </span>
        {row.actor === "you" && (
          <Chip tone="outline" title="You pressed Send or Schedule here">
            you
          </Chip>
        )}
        {row.post_id && (
          <a className={buttonClass({ size: "sm", variant: "ghost" })} href={`https://x.com/i/status/${row.post_id}`} target="_blank" rel="noreferrer">
            Open on X <ArrowUpRight aria-hidden="true" />
          </a>
        )}
      </div>
      {(target || own) && (
        <div className="xp-convo">
          {target && (reply || !own) && <XPostCard post={target} thread={reply && own !== null} />}
          {own && <XPostCard post={own} draft={item.sent === null} label={LEFT[row.status]} />}
        </div>
      )}
      <StepTimeline steps={steps} verdict={VERDICT[row.status]} />
      {row.status === "scheduled" && <ScheduledActions row={row} />}
    </li>
  );
}

/** A post waiting on X's scheduled list: cancel it there, then say so here so the learner hears now. */
function ScheduledActions({ row }: { row: AutopilotRow }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const scheduledUrl = useAutopilot().data?.x_scheduled_url ?? "https://x.com/compose/post/unsent/scheduled";
  const deleted = useMutation({
    mutationFn: () => api.autopilotCancelled(row.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["autopilot-feed"] }),
    onError: (failure) => toast.show({ message: failure.message, tone: "error" }),
  });
  return (
    <div className="sg-option-foot">
      <a className={buttonClass({ size: "sm" })} href={scheduledUrl} target="_blank" rel="noreferrer">
        Cancel on X <ArrowUpRight aria-hidden="true" />
      </a>
      <Button size="sm" variant="ghost" loading={deleted.isPending} title="Tell Asterick you deleted it on X, so it learns now" onClick={() => deleted.mutate()}>
        I deleted it
      </Button>
    </div>
  );
}
