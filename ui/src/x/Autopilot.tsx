import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";

import { api, type AutopilotChannel, type AutopilotChannelName, type AutopilotRow, type AutopilotStatus } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { ago, count } from "../format";
import { Button, buttonClass } from "../ui/Button";
import { Chip, type ChipTone } from "../ui/Chip";
import { Switch } from "../ui/Switch";
import { useToast } from "../ui/Toast";
import { useAutopilot } from "./hooks";

const STATUS: Record<AutopilotStatus, { label: string; tone: ChipTone; title: string }> = {
  scheduling: { label: "Scheduling", tone: "info", title: "Comma is setting the time in X's scheduler" },
  scheduled: { label: "Scheduled on X", tone: "accent-soft", title: "X holds it and will publish it at its time" },
  sending: { label: "Sending", tone: "info", title: "Comma is pressing Reply" },
  sent: { label: "Sent", tone: "accent-soft", title: "Sent; Asterick is looking for it on your profile" },
  posted: { label: "Posted", tone: "accent", title: "Found on your profile" },
  missing: { label: "Deleted or cancelled", tone: "danger", title: "It was not on X after its time. A strong no for the learner." },
  unverified: { label: "Never turned up", tone: "danger", title: "A reply that never showed on your profile" },
  failed: { label: "Failed", tone: "danger", title: "The press did not work, and the channel paused itself" },
  skipped: { label: "Left to you", tone: "muted", title: "It failed a check, so it stayed a suggestion" },
};

const CHANNEL: Record<AutopilotChannelName, { title: string; line: (settings: NonNullable<ReturnType<typeof useAutopilot>["data"]>["settings"]) => string }> = {
  posts: {
    title: "Posts",
    line: ({ posts }) =>
      `Schedules through X at least ${posts.lead_minutes} min ahead, ${posts.window_start}-${posts.window_end} IST, at most ${posts.per_day} a day and ${posts.min_gap_hours} h apart, for drafts scoring ${posts.min_score} or more.`,
  },
  replies: {
    title: "Replies",
    line: ({ replies }) =>
      `Replies to fresh posts under ${replies.max_age_minutes} min old, at most ${replies.per_hour} an hour and ${replies.min_gap_minutes} min apart, ${replies.window_start}-${replies.window_end} IST.`,
  },
};

const when = (iso: string) =>
  new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** The autopilot: its two switches, what it has scheduled on X, and a log of everything it decided and how it turned out. */
export function Autopilot() {
  const { data, error } = useAutopilot();
  const queryClient = useQueryClient();
  const toast = useToast();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["autopilot"] });
  const act = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: refresh,
    onError: (failure) => toast.show({ message: failure.message, tone: "error" }),
  });
  if (!data) return <ScrollPage>{error ? <p className="error">{error.message}</p> : <p className="quiet">Loading…</p>}</ScrollPage>;

  return (
    <ScrollPage wide>
      <p className="quiet">
        Autopilot started on, without a track record, and learns from its mistakes. Every item below carries the checks that let it out, how it turned out, and
        what it earned. Deleting a scheduled post from X's list is the strongest no you can give it.
      </p>
      <Channel channel={data.posts} line={CHANNEL.posts.line(data.settings)} onAct={(action) => act.mutate(action)} />
      <Channel channel={data.replies} line={CHANNEL.replies.line(data.settings)} onAct={(action) => act.mutate(action)} />

      <section className="autopilot-section">
        <div className="autopilot-head">
          <h2 className="section-title">Scheduled on X</h2>
          <a className={buttonClass({ size: "sm" })} href={data.x_scheduled_url} target="_blank" rel="noreferrer">
            X's scheduled list <ArrowUpRight aria-hidden="true" />
          </a>
        </div>
        {data.scheduled.length === 0 ? (
          <p className="quiet">Nothing is waiting on X. The next post is scheduled when a draft clears every check.</p>
        ) : (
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
        )}
      </section>

      <section className="autopilot-section">
        <h2 className="section-title">Autopilot log</h2>
        {data.log.length === 0 ? (
          <p className="quiet">Nothing yet. The first pass runs a few minutes after the server starts.</p>
        ) : (
          <ul className="autopilot-list">
            {data.log.map((row) => (
              <LogRow key={row.id} row={row} />
            ))}
          </ul>
        )}
      </section>
    </ScrollPage>
  );
}

function Channel({ channel, line, onAct }: { channel: AutopilotChannel; line: string; onAct: (action: () => Promise<unknown>) => void }) {
  const name = CHANNEL[channel.channel].title;
  const state = !channel.configured ? "Removed in asterick.toml" : channel.paused ? "Paused" : channel.off ? "Switched off" : "On";
  return (
    <section className="autopilot-section">
      <div className="loop-line">
        <Switch checked={channel.configured && !channel.off} label={`${name} autopilot`} onChange={(on) => onAct(() => api.switchAutopilot(channel.channel, on))} />
        <strong>{name}</strong>
        <Chip tone={channel.running ? "accent" : channel.paused ? "danger" : "muted"}>{state}</Chip>
      </div>
      <span className="mono">{line}</span>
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
        {row.detail && <span className="mono muted">{row.detail}</span>}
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
