import type { Analytics } from "../../api";
import { count } from "../../format";
import { EvilBarChart } from "../../kit/evil/BarChart";
import type { ChartConfig } from "../../kit/evil/chart";

type Day = Analytics["daily"][number];

const shortDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString([], { month: "short", day: "numeric" });
/** The local day as the server writes it: "2026-12-13". */
const isoDay = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** One series in one ink, so there is no legend. The colour is ours, so one entry serves both themes. */
const config = { views: { label: "Views", colors: { light: ["var(--chart-bar)"] } } } satisfies ChartConfig;

/**
 * Views by the day each post went out, the last 28 days. A day's bar is what the posts of that day have gathered
 * since, not what was seen on that day; today is still gathering, so its bar is hatched. The chart is EvilCharts'
 * bar chart (kit/evil); the table under it has the same numbers.
 */
export default function ViewsChart({ daily }: { daily: Day[] }) {
  const posted = daily.filter((day) => day.posts > 0);
  const peak = daily.reduce((best, day) => (day.views > best.views ? day : best), daily[0] ?? { date: "", views: 0, posts: 0 });
  const today = isoDay(new Date());
  const last = daily[daily.length - 1];
  // A tick a week, counted back from the newest day, so the axis ends on a label.
  const ticks = daily.filter((_, index) => (daily.length - 1 - index) % 7 === 0).map((day) => day.date);
  const dayLabel = (iso: string) => (iso === today ? "Today" : shortDate(iso));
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
          <div className="chart-plot" role="group" aria-label={`Views by day posted over the last 28 days. Best day ${shortDate(peak.date)} with ${count(peak.views)} views. The arrow keys move through the days.`}>
            <EvilBarChart data={daily} config={config} className="h-full" barCategoryGap="18%" chartProps={{ margin: { top: 8, right: 0, bottom: 0, left: 0 } }}>
              <EvilBarChart.Grid />
              <EvilBarChart.XAxis dataKey="date" ticks={ticks} interval={0} tickFormatter={dayLabel} />
              <EvilBarChart.YAxis tickFormatter={(value: number) => count(value)} tickCount={4} />
              <EvilBarChart.Tooltip formatLabel={(iso) => (iso === today ? `${shortDate(iso)}, today so far` : shortDate(iso))} extra={[{ key: "posts", label: "Posts that day" }]} />
              <EvilBarChart.Bar dataKey="views" enableHoverHighlight bufferBar={last?.date === today} />
            </EvilBarChart>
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
