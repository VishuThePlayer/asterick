import { useQuery } from "@tanstack/react-query";

import { api, type Analytics as Numbers, type ImpressionKind } from "../api";
import { count } from "../format";
import { SkeletonList } from "../ui/Skeleton";

const KIND: Record<ImpressionKind, string> = {
  original: "Originals",
  reply_autopilot: "Replies by autopilot",
  reply_manual: "Your replies",
  quote: "Quotes",
};
const MEDIAN_KIND = { original: "Originals", reply: "Replies", quote: "Quotes" } as const;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "+12%" against the period before, or nothing when there is no base to compare with. */
function change(now: number | null, before: number | null): { text: string; tone: "up" | "down" | "flat" } | null {
  if (now === null || before === null || before === 0) return null;
  const ratio = (now - before) / before;
  const text = `${ratio >= 0 ? "+" : "−"}${Math.abs(ratio * 100).toFixed(0)}%`;
  return { text, tone: Math.abs(ratio) < 0.005 ? "flat" : ratio > 0 ? "up" : "down" };
}

function Delta({ now, before, label }: { now: number | null; before: number | null; label: string }) {
  const delta = change(now, before);
  if (!delta) return <span className="an-delta">no earlier {label} to compare</span>;
  return (
    <span className="an-delta" data-tone={delta.tone}>
      {delta.text} vs previous {label}
    </span>
  );
}

const percent = (value: number | null) => (value === null ? "–" : `${(value * 100).toFixed(1)}%`);

/** His growth at a glance: impressions first, then medians, engagement, followers and reply share. */
export function Analytics() {
  const numbers = useQuery({ queryKey: ["my-analytics"], queryFn: api.myAnalytics });
  if (numbers.error) return <p className="error">{numbers.error.message}</p>;
  if (!numbers.data) return <SkeletonList rows={2} height={96} />;
  const data = numbers.data;
  const [week, month] = data.impressions;
  const followers = data.followers;
  const lastWeek = followers.length > 0 ? followers[followers.length - 1]!.change : null;
  const engagedWeek = data.engagement.rate_7d;

  return (
    <section className="an" aria-label="How your posts are doing">
      {data.reach.fell && (
        <p className="an-warning" role="alert">
          Your reach fell sharply: {data.reach.detail}. Autopilot posts pause themselves when this happens; resume on the Automation page once you have looked.
        </p>
      )}
      <div className="an-stats">
        {month && (
          <div className="an-stat an-lead">
            <span className="mono">{"Impressions · 28\u00a0d"}</span>
            <span className="an-number">{count(month.total)}</span>
            <Delta now={month.total} before={month.previous} label="28 days" />
          </div>
        )}
        {week && (
          <div className="an-stat">
            <span className="mono">{"Impressions · 7\u00a0d"}</span>
            <span className="an-number">{count(week.total)}</span>
            <Delta now={week.total} before={week.previous} label="7 days" />
          </div>
        )}
        <div className="an-stat">
          <span className="mono">{"Engagement · 28\u00a0d"}</span>
          <span className="an-number">{percent(data.engagement.rate_28d)}</span>
          <Delta now={data.engagement.rate_28d} before={data.engagement.previous_28d} label="28 days" />
        </div>
        <div className="an-stat">
          <span className="mono">{"Engagement · 7\u00a0d"}</span>
          <span className="an-number">{percent(engagedWeek)}</span>
          <span className="an-delta">likes, replies and reposts over views; 2% is good for a niche account</span>
        </div>
        <div className="an-stat">
          <span className="mono">{"Median views · 7\u00a0d"}</span>
          <span className="an-number">{data.reach.median_7d === null ? "–" : count(Math.round(data.reach.median_7d))}</span>
          <Delta now={data.reach.median_7d} before={data.reach.baseline} label="4 weeks" />
        </div>
        <div className="an-stat">
          <span className="mono">Followers</span>
          <span className="an-number">{followers.length > 0 ? count(followers[followers.length - 1]!.followers) : "–"}</span>
          <span className="an-delta" data-tone={lastWeek === null ? undefined : lastWeek > 0 ? "up" : lastWeek < 0 ? "down" : "flat"}>
            {lastWeek === null ? "one week read so far" : `${lastWeek >= 0 ? "+" : "−"}${Math.abs(lastWeek)} this week`}
          </span>
        </div>
        <div className="an-stat">
          <span className="mono">Reply share</span>
          <span className="an-number">{data.reply_share ? percent(data.reply_share.median) : "–"}</span>
          <span className="an-delta">{data.reply_share ? `autopilot replies' views over their parent's, median of ${data.reply_share.n}` : "no autopilot reply measured yet"}</span>
        </div>
      </div>

      <DailyBars daily={data.daily} />

      <div className="an-grid">
        {month && (
          <table className="an-table">
            <caption className="mono">Impressions by kind</caption>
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
        <table className="an-table">
          <caption className="mono">Median views per post</caption>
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
      </div>

      {data.heatmap && <HourMap cells={data.heatmap} />}

      <div className="an-top">
        <span className="mono">This week's mix of autopilot originals</span>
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

      <div className="an-top">
        <span className="mono">Follows gained after a post</span>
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

      {data.top.length > 0 && (
        <div className="an-top">
          <span className="mono">Top posts, 28 days</span>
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
    </section>
  );
}

const shortDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString([], { month: "short", day: "numeric" });

/** Impressions by the day each post went out, the last 28 days: one series, thin bars on a shared baseline. */
function DailyBars({ daily }: { daily: Numbers["daily"] }) {
  const top = Math.max(1, ...daily.map((day) => day.views));
  const width = 560;
  const height = 96;
  const step = width / Math.max(1, daily.length);
  const bar = Math.max(2, step - 2);
  return (
    <figure className="an-chart">
      <figcaption className="mono">Impressions by day posted, last 28 days · peak {count(top)}</figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="Impressions by day for the last 28 days">
        <line x1="0" x2={width} y1={height} y2={height} className="an-axis" vectorEffect="non-scaling-stroke" />
        {daily.map((day, index) => {
          const tall = (day.views / top) * (height - 4);
          return (
            <g key={day.date}>
              <rect className="an-hit" x={index * step} y="0" width={step} height={height}>
                <title>{`${shortDate(day.date)}: ${count(day.views)} impressions from ${day.posts} ${day.posts === 1 ? "post" : "posts"}`}</title>
              </rect>
              {day.views > 0 && <rect className="an-bar" x={index * step + 1} y={height - tall} width={bar} height={tall} rx="2" />}
            </g>
          );
        })}
      </svg>
      {daily.length > 0 && (
        <div className="an-ticks mono" aria-hidden="true">
          <span>{shortDate(daily[0]!.date)}</span>
          <span>{shortDate(daily[daily.length - 1]!.date)}</span>
        </div>
      )}
    </figure>
  );
}

/** Median settled views by weekday and hour: one hue, lighter to darker, empty where he never posted. */
function HourMap({ cells }: { cells: NonNullable<Numbers["heatmap"]> }) {
  const top = Math.max(1, ...cells.map((cell) => cell.median_views));
  const at = (day: number, hour: number) => cells.find((cell) => cell.day === day && cell.hour === hour);
  return (
    <figure className="an-heat">
      <figcaption className="mono">Best hours (your clock): median settled views</figcaption>
      <div className="an-heat-grid" role="table" aria-label="Median views by weekday and hour">
        {DAYS.map((name, day) => (
          <div key={name} className="an-heat-row" role="row">
            <span className="mono" role="rowheader">{name}</span>
            {Array.from({ length: 24 }, (_, hour) => {
              const cell = at(day, hour);
              return (
                <span
                  key={hour}
                  role="cell"
                  className="an-heat-cell"
                  style={cell ? { opacity: 0.2 + 0.8 * (cell.median_views / top) } : undefined}
                  data-empty={cell ? undefined : "true"}
                  title={cell ? `${name} ${hour}:00 · median ${count(Math.round(cell.median_views))} views over ${cell.posts} posts` : `${name} ${hour}:00 · no posts`}
                />
              );
            })}
          </div>
        ))}
      </div>
    </figure>
  );
}
