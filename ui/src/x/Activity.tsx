import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useState } from "react";

import { api, type Autopilot, type AutopilotChannel, type AutopilotRow, type AutopilotStatus, type Post } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { ago, count, median, relativeTime } from "../format";
import { useTasksRunning } from "../shell/tasks";
import { Button, buttonClass } from "../ui/Button";
import { Chip, type ChipTone } from "../ui/Chip";
import { ContextPanel } from "../ui/ContextPanel";
import { DataTable, type Column } from "../ui/DataTable";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Stat } from "../ui/StatStrip";
import { Switch } from "../ui/Switch";
import { useToast } from "../ui/Toast";
import { Tooltip } from "../ui/Tooltip";
import { useAutopilot, useMyPosts, useRefreshMyPosts, useReport } from "./hooks";

const STATUS: Record<AutopilotStatus, { label: string; tone: ChipTone; title: string }> = {
  scheduling: { label: "Scheduling", tone: "info", title: "Comma is setting the time in X's scheduler" },
  scheduled: { label: "Scheduled on X", tone: "accent-soft", title: "X holds it and will publish it at its time" },
  sending: { label: "Sending", tone: "info", title: "Comma is pressing Reply" },
  sent: { label: "Sent", tone: "accent-soft", title: "Sent; Asterick is looking for it on your profile" },
  posted: { label: "Posted", tone: "accent", title: "Found on your profile" },
  missing: { label: "Deleted or cancelled", tone: "danger", title: "It was not on X after its time. A strong no for the learner." },
  unverified: { label: "Never turned up", tone: "danger", title: "A reply that never showed on your profile" },
  failed: { label: "Failed", tone: "danger", title: "The press did not work, and the channel paused itself" },
  skipped: { label: "Skipped", tone: "muted", title: "It failed a check, so autopilot did not send it" },
};

/** Why autopilot skipped, in plain words; the raw check is in the details below. */
const SKIP_REASONS: Record<string, string> = {
  one_per_author: "already replied to this account in the last 24 hours",
  one_per_thread: "already replied in this thread",
  one_per_story: "already posted about this story",
  understood: "could not see what the post shows (a video or image it could not read)",
  source_understood: "could not understand the source",
  source_readable: "could not read the source",
  not_sensitive: "the post touches a sensitive topic",
  in_time: "the post was too old by the time it was ready",
  fresh: "the story is too old",
  grounding: "the reply claimed something the post does not show",
  claims_verified: "a claim could not be checked",
  adds_something: "the reply did not add anything",
  not_a_copy: "too close to someone else's words",
  duplicate: "too close to something already posted",
  risk: "could get muted or reported",
  score: "the draft scored too low",
  voice: "did not sound like you",
  house_rules: "broke one of your rules",
  agreed: "the second reader did not agree",
};

function skipReason(detail: string): string {
  const check = detail.split(":", 1)[0]?.trim() ?? "";
  return SKIP_REASONS[check] ?? detail;
}

/** What each switch lets the autopilot do, from asterick.toml; shown on hover. */
function settingsLine(channel: AutopilotChannel, { settings }: Autopilot): string {
  if (channel.channel === "posts") {
    const posts = settings.posts;
    return `Schedules through X at least ${posts.lead_minutes} min ahead, ${posts.window_start}-${posts.window_end} IST, at most ${posts.per_day} a day and ${posts.min_gap_hours} h apart, for drafts scoring ${posts.min_score} or more.`;
  }
  const replies = settings.replies;
  return `Replies to fresh posts under ${replies.max_age_minutes} min old, at most ${replies.per_hour} an hour and ${replies.min_gap_minutes} min apart, ${replies.window_start}-${replies.window_end} IST.`;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type Segment = "autopilot" | "posts";

/** What happened on X: the autopilot's switches and what it scheduled, his medians, and one list of the autopilot's log or his posts. */
export function Activity() {
  const { data, error } = useAutopilot();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [chosen, setChosen] = useState<Segment | null>(null);
  const act = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["autopilot"] }),
    onError: (failure) => toast.show({ message: failure.message, tone: "error" }),
  });
  if (!data) return <ScrollPage>{error ? <p className="error">{error.message}</p> : <p className="quiet">Loading…</p>}</ScrollPage>;
  const segment = chosen ?? (data.log.length > 0 ? "autopilot" : "posts");

  return (
    <ScrollPage wide>
      <div className="channels">
        <Channel channel={data.posts} settings={settingsLine(data.posts, data)} onAct={(action) => act.mutate(action)} />
        <Channel channel={data.replies} settings={settingsLine(data.replies, data)} onAct={(action) => act.mutate(action)} />
      </div>

      {data.scheduled.length > 0 && (
        <section className="autopilot-section">
          <div className="section-head">
            <h2 className="section-title">Scheduled on X</h2>
            <a className={buttonClass({ size: "sm" })} href={data.x_scheduled_url} target="_blank" rel="noreferrer">
              X's scheduled list <ArrowUpRight aria-hidden="true" />
            </a>
          </div>
          <ul className="autopilot-list">
            {data.scheduled.map((row) => (
              <li key={row.id} className="autopilot-row">
                <div className="autopilot-main">
                  <span className="mono">
                    {row.scheduled_for ? when(row.scheduled_for) : "–"} · {row.mode === "quote" ? "quote" : "post"}
                    {row.score !== null && ` · score ${row.score.toFixed(1)}`}
                  </span>
                  <p className="autopilot-text">{row.text}</p>
                </div>
                <div className="autopilot-actions">
                  <a className={buttonClass({ size: "sm" })} href={data.x_scheduled_url} target="_blank" rel="noreferrer">
                    Cancel on X <ArrowUpRight aria-hidden="true" />
                  </a>
                  <Button size="sm" variant="ghost" title="Tell Asterick you deleted it on X, so it learns now" onClick={() => act.mutate(() => api.autopilotCancelled(row.id))}>
                    I deleted it
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Medians />

      <SegmentedControl
        label="Activity"
        value={segment}
        onChange={setChosen}
        options={[
          { value: "autopilot", label: "Autopilot", count: data.log.length },
          { value: "posts", label: "Your posts" },
        ]}
      />
      {segment === "autopilot" ? <Log rows={data.log} /> : <Posts />}
    </ScrollPage>
  );
}

function Channel({ channel, settings, onAct }: { channel: AutopilotChannel; settings: string; onAct: (action: () => Promise<unknown>) => void }) {
  const name = channel.channel === "posts" ? "Posts" : "Replies";
  const state = !channel.configured ? "Removed in asterick.toml" : channel.paused ? "Paused" : channel.off ? "Off" : "On";
  return (
    <section className="autopilot-section">
      <div className="loop-line">
        <Switch checked={channel.configured && !channel.off} label={`${name} autopilot`} onChange={(on) => onAct(() => api.switchAutopilot(channel.channel, on))} />
        <Tooltip label={settings}>
          <strong tabIndex={0}>{name}</strong>
        </Tooltip>
        <Chip tone={channel.running ? "accent" : channel.paused ? "danger" : "muted"}>{state}</Chip>
      </div>
      {channel.paused && (
        <div className="loop-paused">
          <span>Paused itself: {channel.paused}</span>
          <Button size="sm" onClick={() => onAct(() => api.resumeAutopilot(channel.channel))}>
            Resume
          </Button>
        </div>
      )}
    </section>
  );
}

/** Median views at about 24 h for each kind of post, with the n behind each; for replies also their share of the parent's views. */
function Medians() {
  const report = useReport().data;
  const posts = useMyPosts().data ?? [];
  if (!report) return null;
  const since = Date.now() - report.days * 86_400_000;
  const shares = posts.flatMap((post) =>
    post.is_reply && post.views !== null && post.parent_views && post.created_at && new Date(post.created_at).getTime() > since ? [post.views / post.parent_views] : [],
  );
  const share = median(shares);

  return (
    <section className="autopilot-section" aria-label="Medians">
      <h2 className="section-title">
        Medians, last {report.days} days <span className="mono">views at about 24 h</span>
      </h2>
      <div className="stat-row">
        {report.kinds.map((kind) => (
          <div key={kind.kind} className="stat">
            <span className="mono">
              {kind.kind} · {kind.posts}
            </span>
            <span className="stat-number">{count(kind.median_views_24h)}</span>
            <span className="mono muted">
              n={kind.with_views}
              {kind.kind === "Replies" && share !== null && ` · ${(share * 100).toFixed(1)}% of the parent's views (n=${shares.length})`}
            </span>
          </div>
        ))}
        <div className="stat">
          <span className="mono">Followers</span>
          <span className="stat-number">
            {count(report.followers_then)} → {count(report.followers_now)}
          </span>
        </div>
      </div>
    </section>
  );
}

function Log({ rows }: { rows: AutopilotRow[] }) {
  if (rows.length === 0) return <p className="quiet">Nothing yet. The first pass runs a few minutes after the server starts.</p>;
  return (
    <ul className="autopilot-list">
      {rows.map((row) => (
        <LogRow key={row.id} row={row} />
      ))}
    </ul>
  );
}

function LogRow({ row }: { row: AutopilotRow }) {
  const status = STATUS[row.status];
  const failed = row.checks.filter((check) => !check.passed);
  const target = row.channel === "replies" && row.parent_handle ? `reply to @${row.parent_handle}` : row.mode === "quote" ? "quote" : "post";
  const views =
    row.views_2h !== null || row.views_24h !== null ? `views: ${count(row.views_2h)} at 2 h, ${count(row.views_24h)} at 24 h` : row.status === "posted" ? "views not read yet" : null;
  return (
    <li className="autopilot-row">
      <div className="autopilot-main">
        <span className="autopilot-meta">
          <Chip tone={status.tone} title={status.title}>
            {status.label}
          </Chip>
          <span className="mono">
            {target} · {row.scheduled_for ? `for ${when(row.scheduled_for)}` : ago(row.acted_at)}
            {row.score !== null && ` · score ${row.score.toFixed(1)}`}
            {views && ` · ${views}`}
          </span>
          {row.post_id && (
            <a className="link" href={`https://x.com/i/status/${row.post_id}`} target="_blank" rel="noreferrer">
              open
            </a>
          )}
        </span>
        {row.text && <p className="autopilot-text">{row.text}</p>}
        {row.detail && <span className="muted">{row.status === "skipped" ? `Skipped: ${skipReason(row.detail)}` : row.detail}</span>}
        {row.checks.length > 0 && (
          <details className="autopilot-checks">
            <summary className="mono">
              {failed.length === 0 ? `all ${row.checks.length} checks passed` : `${failed.length} of ${row.checks.length} checks failed: ${failed.map((check) => check.name).join(", ")}`}
            </summary>
            <ul>
              {row.checks.map((check) => (
                <li key={check.name} className={check.passed ? "mono" : "mono error"}>
                  {check.passed ? "passed" : "failed"} · {check.name} · {check.detail}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </li>
  );
}

const viewsOf = (posts: Post[]) => posts.flatMap((post) => (post.views === null ? [] : [post.views]));

/** His posts, each against the median of its kind; a row opens its numbers. */
function Posts() {
  const posts = useMyPosts();
  const refresh = useRefreshMyPosts();
  const reading = useTasksRunning(["x.refresh_own"]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const all = posts.data ?? [];
  const selected = all.find((post) => post.id === selectedId);
  const medians = {
    reply: median(viewsOf(all.filter((post) => post.is_reply))),
    original: median(viewsOf(all.filter((post) => !post.is_reply))),
  };
  const times = (post: Post) => {
    const base = post.is_reply ? medians.reply : medians.original;
    return post.views === null || !base ? "–" : `${(post.views / base).toFixed(1)}×`;
  };

  const columns: Column<Post>[] = [
    { key: "posted", header: "Posted", cell: (post) => <span className="mono">{post.created_at ? relativeTime(post.created_at) : "–"}</span> },
    {
      key: "post",
      header: "Post",
      grow: true,
      cell: (post) => (
        <>
          {post.is_reply && <span className="mono">reply{post.reply_to_handle && ` to @${post.reply_to_handle}`} · </span>}
          {post.text || "(media only)"}
        </>
      ),
    },
    { key: "views", header: "Views", numeric: true, cell: (post) => count(post.views) },
    { key: "times", header: "× median", numeric: true, cell: times },
    { key: "likes", header: "Likes", numeric: true, cell: (post) => count(post.likes) },
    { key: "replies", header: "Replies", numeric: true, cell: (post) => count(post.replies) },
  ];

  return (
    <>
      <DataTable
        label="Your posts"
        columns={columns}
        rows={posts.data}
        rowKey={(post) => post.id}
        loading={posts.isLoading}
        error={posts.error?.message}
        onRetry={() => void posts.refetch()}
        empty="Nothing tracked yet. Refresh from X to read your posts."
        selectedKey={selectedId}
        onRowClick={(post) => setSelectedId(post.id === selectedId ? null : post.id)}
        toolbar={
          <Button size="sm" icon={RefreshCw} loading={refresh.isPending || reading} onClick={() => refresh.mutate()}>
            Refresh from X
          </Button>
        }
      />
      <ContextPanel open={Boolean(selected)} title={selected?.is_reply ? "Reply" : "Post"} subtitle={selected?.created_at ? relativeTime(selected.created_at) : undefined} onClose={() => setSelectedId(null)}>
        {selected && <PostDetails post={selected} />}
      </ContextPanel>
    </>
  );
}

function PostDetails({ post }: { post: Post }) {
  return (
    <div className="post-details">
      <p className="post-text">{post.text || "(media only)"}</p>
      <div className="post-chips">
        {post.is_reply && <Chip>{post.reply_to_handle ? `Reply to @${post.reply_to_handle}` : "Reply"}</Chip>}
        {post.media_type && post.media_type !== "none" && <Chip>{post.media_type}</Chip>}
      </div>
      <div className="stat-row">
        <Stat label="Views" value={count(post.views)} />
        <Stat label="Likes" value={count(post.likes)} />
        <Stat label="Replies" value={count(post.replies)} />
        <Stat label="Reposts" value={count(post.reposts)} />
      </div>
      <p className="mono">
        {post.captured_at && `Numbers from ${relativeTime(post.captured_at)}`}
        {post.followers !== null && ` · ${count(post.followers)} followers then`}
        {post.parent_views !== null && ` · the parent had ${count(post.parent_views)} views`}
      </p>
      <a className={buttonClass()} href={`https://x.com/i/status/${post.id}`} target="_blank" rel="noreferrer">
        Open on X <ArrowUpRight aria-hidden="true" />
      </a>
    </div>
  );
}
