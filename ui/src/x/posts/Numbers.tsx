import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, type ReactNode } from "react";

import { api, type GroupMedian, type ImpressionKind } from "../../api";
import { count } from "../../format";
import { Metric } from "../../kit/arc/MetricCard";
import { DataTable } from "../../ui/DataTable";
import { Skeleton } from "../../ui/Skeleton";

/** The chart library loads only when Posts is opened. */
const ViewsChart = lazy(() => import("./ViewsChart"));

const KIND: Record<ImpressionKind, string> = {
  original: "Originals",
  reply_autopilot: "Replies by autopilot",
  reply_manual: "Your replies",
  quote: "Quotes",
};
const MEDIAN_KIND = { original: "Originals", reply: "Replies", quote: "Quotes" } as const;

/** "+12%" against the period before, or nothing when there is no base to compare with. */
function change(now: number | null, before: number | null): { text: string; tone: "up" | "down" | "flat" } | null {
  if (now === null || before === null || before === 0) return null;
  const ratio = (now - before) / before;
  const text = `${ratio >= 0 ? "+" : "−"}${Math.abs(ratio * 100).toFixed(0)}%`;
  return { text, tone: Math.abs(ratio) < 0.005 ? "flat" : ratio > 0 ? "up" : "down" };
}

/** The same change as a number, for sorting; null when there is no base. */
const ratio = (now: number | null, before: number | null) => (now === null || before === null || before === 0 ? null : (now - before) / before);

/** The change against the period before, as an arrow and words ("▲ up 12% on the previous 4 weeks"), never as a colour.
 *  Null when there is no base to compare with: an absent fact is not printed. */
function delta(now: number | null, before: number | null, label: string): ReactNode {
  const moved = change(now, before);
  if (!moved) return null;
  if (moved.tone === "flat") return `level with the previous ${label}`;
  const up = moved.tone === "up";
  return (
    <>
      <span aria-hidden="true">{up ? "▲" : "▼"}</span> {up ? "up" : "down"} {moved.text.slice(1)} on the previous {label}
    </>
  );
}

const HEADLINES = ["Median views, 7 days", "Impressions, 28 days", "Engagement, 28 days", "Followers"];

const percent = (value: number | null) => (value === null ? "–" : `${(value * 100).toFixed(1)}%`);

/** How his posts are doing: the medians first, then impressions, engagement, followers, and the posts that did most. */
export function Numbers() {
  const numbers = useQuery({ queryKey: ["my-analytics"], queryFn: api.myAnalytics });
  if (numbers.error) return <p className="error">Your numbers could not load: {numbers.error.message}</p>;
  if (!numbers.data)
    return (
      <div className="an" aria-busy="true">
        <dl className="an-stats">
          {HEADLINES.map((label) => (
            <div key={label} className="metric">
              <dt>{label}</dt>
              <dd>
                <Skeleton width="60%" height={24} />
              </dd>
            </div>
          ))}
        </dl>
        <Skeleton height={220} />
      </div>
    );
  const data = numbers.data;
  const [week, month] = data.impressions;
  const followers = data.followers;
  const latest = followers[followers.length - 1];
  const lastWeek = latest?.change ?? null;
  const shortTotal = (kind: ImpressionKind) => week?.by_kind.find((other) => other.kind === kind)?.total ?? 0;

  return (
    <div className="an" aria-label="How your posts are doing">
      {data.reach.fell && (
        <p className="an-warning" role="alert">
          Your reach fell sharply: {data.reach.detail}. Posts pauses itself when this happens; the reason and Resume are in the header.
        </p>
      )}
      <dl className="an-stats">
        <Metric
          label={HEADLINES[0]!}
          value={data.reach.median_7d}
          text={count(data.reach.median_7d === null ? null : Math.round(data.reach.median_7d))}
          change={delta(data.reach.median_7d, data.reach.baseline, "4 weeks")}
          tone={data.reach.fell ? "attention" : undefined}
        />
        {month && <Metric label={HEADLINES[1]!} value={month.total} text={count(month.total)} change={delta(month.total, month.previous, "28 days")} />}
        <Metric
          label={HEADLINES[2]!}
          value={data.engagement.rate_28d}
          text={percent(data.engagement.rate_28d)}
          title="Likes, replies and reposts over views"
          change={delta(data.engagement.rate_28d, data.engagement.previous_28d, "28 days")}
        />
        <Metric
          label={HEADLINES[3]!}
          value={latest?.followers ?? null}
          text={count(latest?.followers ?? null)}
          series={followers.map((week) => week.followers)}
          change={
            lastWeek === null ? null : lastWeek === 0 ? (
              "none gained last week"
            ) : (
              <>
                <span aria-hidden="true">{lastWeek > 0 ? "▲" : "▼"}</span> {lastWeek > 0 ? `${lastWeek} gained` : `${-lastWeek} lost`} last week
              </>
            )
          }
        />
      </dl>

      <Suspense fallback={<Skeleton height={220} />}>
        <ViewsChart daily={data.daily} />
      </Suspense>

      <details className="x-fold an-more">
        <summary>The breakdown: by kind, by who wrote it, top posts, follows and this week's mix</summary>
      <dl className="an-stats">
        {week && <Metric label="Impressions, 7 days" value={week.total} text={count(week.total)} change={delta(week.total, week.previous, "7 days")} />}
        <Metric label="Engagement, 7 days" value={data.engagement.rate_7d} text={percent(data.engagement.rate_7d)} title="Likes, replies and reposts over views" />
        <Metric
          label="Reply share"
          value={data.reply_share?.median ?? null}
          text={percent(data.reply_share?.median ?? null)}
          title="Autopilot replies' views over their parent's"
          change={data.reply_share ? `of the parent's views, median of ${data.reply_share.n}` : "no autopilot reply measured yet"}
        />
      </dl>
      <div className="an-grid">
        <Block title="Median views per post">
          <DataTable
            compact
            label="Median views per post"
            rows={data.kinds}
            rowKey={(kind) => kind.kind}
            empty="No post has views read yet."
            columns={[
              { key: "kind", header: "Kind", grow: true, sort: (kind) => MEDIAN_KIND[kind.kind], cell: (kind) => MEDIAN_KIND[kind.kind] },
              { key: "d7", header: "7 days", numeric: true, sort: (kind) => kind.median_7d, cell: (kind) => <span title={`From ${kind.n_7d} posts`}>{kind.median_7d === null ? "–" : count(Math.round(kind.median_7d))}</span> },
              { key: "d28", header: "28 days", numeric: true, sort: (kind) => kind.median_28d, cell: (kind) => <span title={`From ${kind.n_28d} posts`}>{kind.median_28d === null ? "–" : count(Math.round(kind.median_28d))}</span> },
              { key: "change", header: "vs previous 28", numeric: true, sort: (kind) => ratio(kind.median_28d, kind.previous_28d), cell: (kind) => change(kind.median_28d, kind.previous_28d)?.text ?? "–" },
            ]}
          />
        </Block>
        {month && (
          <Block title="Impressions by kind">
            <DataTable
              compact
              label="Impressions by kind"
              rows={month.by_kind}
              rowKey={(kind) => kind.kind}
              empty="No impressions read yet."
              columns={[
                { key: "kind", header: "Kind", grow: true, sort: (kind) => KIND[kind.kind], cell: (kind) => KIND[kind.kind] },
                { key: "d7", header: "7 days", numeric: true, sort: (kind) => shortTotal(kind.kind), cell: (kind) => count(shortTotal(kind.kind)) },
                { key: "d28", header: "28 days", numeric: true, sort: (kind) => kind.total, cell: (kind) => count(kind.total) },
                { key: "change", header: "vs previous 28", numeric: true, sort: (kind) => ratio(kind.total, kind.previous), cell: (kind) => change(kind.total, kind.previous)?.text ?? "–" },
              ]}
            />
          </Block>
        )}
        <WhoWrote />
        {data.top.length > 0 && (
          <Block title="Top posts, 28 days">
            <DataTable
              compact
              label="Top posts, 28 days"
              rows={data.top}
              rowKey={(post) => post.id}
              empty="No post has views read yet."
              columns={[
                { key: "post", header: "Post", grow: true, sort: (post) => post.text, cell: (post) => <PostLink id={post.id} text={post.text} /> },
                { key: "kind", header: "Kind", sort: (post) => KIND[post.kind], cell: (post) => <span className="an-kind">{KIND[post.kind]}</span> },
                { key: "views", header: "Views", numeric: true, sort: (post) => post.views, cell: (post) => count(post.views) },
              ]}
            />
          </Block>
        )}
        <Block title="Follows gained after a post" note={data.follows_note}>
          <DataTable
            compact
            label="Follows gained after a post"
            rows={data.follows}
            rowKey={(post) => post.id}
            empty="None measurable yet."
            columns={[
              { key: "post", header: "Post", grow: true, sort: (post) => post.text, cell: (post) => <PostLink id={post.id} text={post.text} /> },
              { key: "kind", header: "Kind", sort: (post) => KIND[post.kind], cell: (post) => <span className="an-kind">{KIND[post.kind]}</span> },
              { key: "gained", header: "Gained", numeric: true, sort: (post) => post.gained, cell: (post) => `${post.gained > 0 ? "+" : ""}${post.gained}` },
            ]}
          />
        </Block>
        {data.mix.length > 0 && (
          <Block title="This week's mix of autopilot originals">
            <DataTable
              compact
              label="This week's mix of autopilot originals"
              rows={data.mix}
              rowKey={(share) => share.bucket}
              empty="No autopilot original this week."
              columns={[
                { key: "bucket", header: "Kind", grow: true, sort: (share) => share.bucket, cell: (share) => share.bucket.charAt(0).toUpperCase() + share.bucket.slice(1) },
                { key: "count", header: "Posts", numeric: true, sort: (share) => share.count, cell: (share) => count(share.count) },
                { key: "pct", header: "Share", numeric: true, sort: (share) => share.pct, cell: (share) => `${share.pct}%` },
                { key: "target", header: "Target", numeric: true, sort: (share) => share.target_pct, cell: (share) => `${share.target_pct}%` },
              ]}
            />
          </Block>
        )}
      </div>
      </details>
    </div>
  );
}

/** One table of the breakdown under its own small heading; a note about how it was measured stands under it. */
function Block({ title, hint, note, children }: { title: string; hint?: string; note?: string; children: ReactNode }) {
  return (
    <section className="an-block" aria-label={title}>
      <h3 className="x-sub-title" title={hint}>
        {title}
      </h3>
      {children}
      {note && <p className="an-note">{note}</p>}
    </section>
  );
}

function PostLink({ id, text }: { id: string; text: string }) {
  return (
    <a className="link" href={`https://x.com/i/status/${id}`} target="_blank" rel="noreferrer" title={text || undefined}>
      {text || "(media only)"}
    </a>
  );
}

const WHO: Record<GroupMedian["who"], string> = { him: "You", asterick: "Asterick, sent by you", autopilot: "Autopilot" };
const KIND_TITLE: Record<string, string> = { original: "Posts", quote: "Quotes", reply: "Replies" };

/** His posts against Asterick's by kind. Standing is where a post stands among his own of the kind, 0 to 100. */
function WhoWrote() {
  const overview = useQuery({ queryKey: ["learning-overview"], queryFn: api.learningOverview, refetchInterval: 60_000 });
  if (overview.error) return <p className="error">{overview.error.message}</p>;
  const medians = overview.data?.medians ?? [];
  if (medians.length === 0) return null;
  return (
    <Block title="Median by who wrote it" hint="Standing is where a post stands among your own of the kind, 0 to 100, once it is a day old." note="Standing is 0 to 100 among your own posts of the kind.">
      <DataTable
        compact
        label="Median by who wrote it"
        rows={medians}
        rowKey={(group) => `${group.kind}-${group.who}`}
        empty="Nothing measured yet."
        columns={[
          { key: "kind", header: "Kind", sort: (group) => KIND_TITLE[group.kind] ?? group.kind, cell: (group) => KIND_TITLE[group.kind] ?? group.kind },
          { key: "who", header: "Written by", grow: true, sort: (group) => WHO[group.who], cell: (group) => WHO[group.who] },
          { key: "posts", header: "Posts", numeric: true, sort: (group) => group.posts, cell: (group) => group.posts },
          { key: "views", header: "Views", numeric: true, sort: (group) => group.median_views, cell: (group) => (group.median_views === null ? "–" : count(Math.round(group.median_views))) },
          { key: "standing", header: "Standing", numeric: true, sort: (group) => group.median_standing, cell: (group) => (group.median_standing === null ? "–" : Math.round(group.median_standing)) },
        ]}
      />
    </Block>
  );
}
