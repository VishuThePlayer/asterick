import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, type ReactNode } from "react";

import { api, type GroupMedian, type ImpressionKind } from "../../api";
import { count } from "../../format";
import { Skeleton, SkeletonList } from "../../ui/Skeleton";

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

/** The change against the period before. Nothing at all when there is no base to compare with: an absent fact is not printed. */
function Delta({ now, before, label }: { now: number | null; before: number | null; label: string }) {
  const delta = change(now, before);
  if (!delta) return null;
  return (
    <span className="an-delta" data-tone={delta.tone}>
      {delta.text} vs previous {label}
    </span>
  );
}

function Stat({ label, value, children, title }: { label: string; value: string; children?: ReactNode; title?: string }) {
  return (
    <div className="an-stat" title={title}>
      <span className="an-label">{label}</span>
      <span className="an-number">{value}</span>
      {children}
    </div>
  );
}

const percent = (value: number | null) => (value === null ? "–" : `${(value * 100).toFixed(1)}%`);

/** How his posts are doing: the medians first, then impressions, engagement, followers, and the posts that did most. */
export function Numbers() {
  const numbers = useQuery({ queryKey: ["my-analytics"], queryFn: api.myAnalytics });
  if (numbers.error) return <p className="error">Your numbers could not load: {numbers.error.message}</p>;
  if (!numbers.data) return <SkeletonList rows={2} height={64} />;
  const data = numbers.data;
  const [week, month] = data.impressions;
  const followers = data.followers;
  const lastWeek = followers.length > 0 ? followers[followers.length - 1]!.change : null;

  return (
    <div className="an" aria-label="How your posts are doing">
      {data.reach.fell && (
        <p className="an-warning" role="alert">
          Your reach fell sharply: {data.reach.detail}. Posts pauses itself when this happens; the reason and Resume are in the header.
        </p>
      )}
      <div className="an-stats">
        <Stat label="Median views, 7 days" value={data.reach.median_7d === null ? "–" : count(Math.round(data.reach.median_7d))}>
          <Delta now={data.reach.median_7d} before={data.reach.baseline} label="4 weeks" />
        </Stat>
        {month && (
          <Stat label="Impressions, 28 days" value={count(month.total)}>
            <Delta now={month.total} before={month.previous} label="28 days" />
          </Stat>
        )}
        <Stat label="Engagement, 28 days" value={percent(data.engagement.rate_28d)} title="Likes, replies and reposts over views">
          <Delta now={data.engagement.rate_28d} before={data.engagement.previous_28d} label="28 days" />
        </Stat>
        <Stat label="Followers" value={followers.length > 0 ? count(followers[followers.length - 1]!.followers) : "–"}>
          {lastWeek !== null && (
            <span className="an-delta" data-tone={lastWeek > 0 ? "up" : lastWeek < 0 ? "down" : "flat"}>
              {lastWeek >= 0 ? "+" : "−"}
              {Math.abs(lastWeek)} this week
            </span>
          )}
        </Stat>
      </div>

      <Suspense fallback={<Skeleton height={220} />}>
        <ViewsChart daily={data.daily} />
      </Suspense>

      <details className="x-fold an-more">
        <summary>The breakdown: by kind, by who wrote it, top posts, follows and this week's mix</summary>
      <div className="an-stats">
        {week && (
          <Stat label="Impressions, 7 days" value={count(week.total)}>
            <Delta now={week.total} before={week.previous} label="7 days" />
          </Stat>
        )}
        <Stat label="Engagement, 7 days" value={percent(data.engagement.rate_7d)} title="Likes, replies and reposts over views" />
        <Stat label="Reply share" value={data.reply_share ? percent(data.reply_share.median) : "–"} title="Autopilot replies' views over their parent's">
          <span className="an-delta">{data.reply_share ? `of the parent's views, median of ${data.reply_share.n}` : "no autopilot reply measured yet"}</span>
        </Stat>
      </div>
      <div className="an-grid">
        <table className="an-table">
          <caption>Median views per post</caption>
          <thead>
            <tr>
              <th scope="col">Kind</th>
              <th scope="col">7 days</th>
              <th scope="col">28 days</th>
              <th scope="col">vs previous 28</th>
            </tr>
          </thead>
          <tbody>
            {data.kinds.map((kind) => (
              <tr key={kind.kind}>
                <th scope="row">{MEDIAN_KIND[kind.kind]}</th>
                <td title={`n=${kind.n_7d}`}>{kind.median_7d === null ? "–" : count(Math.round(kind.median_7d))}</td>
                <td title={`n=${kind.n_28d}`}>{kind.median_28d === null ? "–" : count(Math.round(kind.median_28d))}</td>
                <td>{change(kind.median_28d, kind.previous_28d)?.text ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <WhoWrote />
        {month && (
          <table className="an-table">
            <caption>Impressions by kind</caption>
            <thead>
              <tr>
                <th scope="col">Kind</th>
                <th scope="col">7 days</th>
                <th scope="col">28 days</th>
                <th scope="col">vs previous 28</th>
              </tr>
            </thead>
            <tbody>
              {month.by_kind.map((kind) => {
                const short = week?.by_kind.find((other) => other.kind === kind.kind);
                return (
                  <tr key={kind.kind}>
                    <th scope="row">{KIND[kind.kind]}</th>
                    <td>{count(short?.total ?? 0)}</td>
                    <td>{count(kind.total)}</td>
                    <td>{change(kind.total, kind.previous)?.text ?? "–"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="an-grid">
        {data.top.length > 0 && (
          <div className="an-top">
            <span className="an-label">Top posts, 28 days</span>
            <ol>
              {data.top.map((post) => (
                <li key={post.id}>
                  <a className="link truncate" href={`https://x.com/i/status/${post.id}`} target="_blank" rel="noreferrer">
                    {post.text || "(media only)"}
                  </a>
                  <span className="mono">
                    {count(post.views)} · {KIND[post.kind]}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
        <div className="an-top">
          <span className="an-label">Follows gained after a post</span>
          {data.follows.length === 0 ? (
            <p className="quiet">None measurable yet. {data.follows_note}</p>
          ) : (
            <>
              <ol>
                {data.follows.map((post) => (
                  <li key={post.id}>
                    <a className="link truncate" href={`https://x.com/i/status/${post.id}`} target="_blank" rel="noreferrer">
                      {post.text || "(media only)"}
                    </a>
                    <span className="mono">
                      {post.gained > 0 ? "+" : ""}
                      {post.gained} · {KIND[post.kind]}
                    </span>
                  </li>
                ))}
              </ol>
              <p className="quiet">{data.follows_note}</p>
            </>
          )}
        </div>
        {data.mix.length > 0 && (
          <div className="an-top">
            <span className="an-label">This week's mix of autopilot originals</span>
            <ul>
              {data.mix.map((share) => (
                <li key={share.bucket}>
                  <span>{share.bucket}</span>
                  <span className="mono">
                    {count(share.count)} · {share.pct}% (target {share.target_pct}%)
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      </details>
    </div>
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
  const kinds = [...new Set(medians.map((group) => group.kind))];
  return (
    <table className="an-table">
      <caption title="Standing is where a post stands among your own of the kind, 0 to 100, once it is a day old.">
        Median by who wrote it · standing is 0 to 100 among your own
      </caption>
      <thead>
        <tr>
          <th scope="col">Kind</th>
          <th scope="col">Written by</th>
          <th scope="col">Posts</th>
          <th scope="col">Views</th>
          <th scope="col">Standing</th>
        </tr>
      </thead>
      <tbody>
        {kinds.flatMap((kind) =>
          medians
            .filter((group) => group.kind === kind)
            .map((group) => (
              <tr key={`${kind}-${group.who}`}>
                <th scope="row">{KIND_TITLE[kind] ?? kind}</th>
                <td>{WHO[group.who]}</td>
                <td>{group.posts}</td>
                <td>{group.median_views === null ? "–" : count(Math.round(group.median_views))}</td>
                <td>{group.median_standing === null ? "–" : Math.round(group.median_standing)}</td>
              </tr>
            )),
        )}
      </tbody>
    </table>
  );
}

