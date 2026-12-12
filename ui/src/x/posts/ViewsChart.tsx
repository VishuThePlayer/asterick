import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import type { Analytics } from "../../api";
import { count } from "../../format";

type Day = Analytics["daily"][number];

const shortDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString([], { month: "short", day: "numeric" });
const TICK = { fill: "var(--text-3)", fontSize: 12, fontFamily: "var(--sans)" };

function Tip({ active, payload }: { active?: boolean; payload?: { payload: Day }[] }) {
  const day = active ? payload?.[0]?.payload : undefined;
  if (!day) return null;
  return (
    <div className="chart-tip">
      <span className="quiet">{shortDate(day.date)}</span>
      <strong>{count(day.views)} views</strong>
      <span className="quiet">
        from {day.posts} {day.posts === 1 ? "post" : "posts"} that day
      </span>
    </div>
  );
}

/**
 * Views by the day each post went out, the last 28 days: one series, one ink, so no legend. A day's bar is what
 * the posts of that day have gathered since, not what was seen on that day. The table under it has the same numbers.
 * The dress is EvilCharts' (MIT), re-drawn with plain Recharts props: no axis lines or tick marks, a dashed grid
 * on the value axis only, no hover band, and the bar under the pointer in full ink while the rest stay back.
 */
export default function ViewsChart({ daily }: { daily: Day[] }) {
  const posted = daily.filter((day) => day.posts > 0);
  const peak = daily.reduce((best, day) => (day.views > best.views ? day : best), daily[0] ?? { date: "", views: 0, posts: 0 });
  return (
    <figure className="chart">
      <figcaption>
        <span className="x-sub-title">Views by day posted</span>
        <span className="x-sub-note">
          last 28 days{peak.views > 0 ? `, best ${shortDate(peak.date)} with ${count(peak.views)}` : ""}
        </span>
      </figcaption>
      {posted.length === 0 ? (
        <p className="quiet">No post in the last 28 days has views read yet.</p>
      ) : (
        <>
          <div className="chart-plot" role="img" aria-label={`Views by day posted over the last 28 days. Best day ${shortDate(peak.date)} with ${count(peak.views)} views.`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={daily} margin={{ top: 8, right: 0, bottom: 0, left: 0 }} barCategoryGap={2}>
                <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 3" />
                <XAxis dataKey="date" tickFormatter={shortDate} tick={TICK} tickLine={false} axisLine={false} interval={6} tickMargin={8} />
                <YAxis tickFormatter={(value: number) => count(value)} tick={TICK} tickLine={false} axisLine={false} width={44} tickCount={4} />
                <Tooltip content={<Tip />} cursor={false} isAnimationActive={false} />
                <Bar dataKey="views" fill="var(--chart-bar)" activeBar={{ fill: "var(--ink)" }} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <details className="x-fold">
            <summary>As a table</summary>
            <table className="an-table chart-table">
              <thead>
                <tr>
                  <th scope="col">Day posted</th>
                  <th scope="col">Posts</th>
                  <th scope="col">Views</th>
                </tr>
              </thead>
              <tbody>
                {posted.map((day) => (
                  <tr key={day.date}>
                    <th scope="row">{shortDate(day.date)}</th>
                    <td>{day.posts}</td>
                    <td>{count(day.views)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </figure>
  );
}
