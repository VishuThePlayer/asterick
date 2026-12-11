import { count } from "../format";
import { useReport } from "./hooks";

/** Posted drafts, score against views, are listed raw until there are enough for a trend to mean anything. */
const MIN_FOR_A_TREND = 30;

/** Plain counts and medians of the last weeks, each with the n behind it. No trend, no correlation. */
export function ReportPanel() {
  const report = useReport().data;
  if (!report) return null;
  const { reads } = report;
  return (
    <section className="report" aria-label="Report">
      <h2 className="section-title">
        Last {report.days} days <span className="mono">medians are of views at about 24 h</span>
      </h2>
      <dl className="report-rows">
        <div>
          <dt>Followers</dt>
          <dd className="mono">
            {count(report.followers_then)} → {count(report.followers_now)}
          </dd>
        </div>
        {report.kinds.map((kind) => (
          <div key={kind.kind}>
            <dt>{kind.kind}</dt>
            <dd className="mono">
              {kind.posts} · median {count(kind.median_views_24h)} <span className="muted">(n={kind.with_views})</span>
            </dd>
          </div>
        ))}
      </dl>
      <h3 className="mono">
        Posted drafts, score and views: {report.posted_drafts.length} so far
        {report.posted_drafts.length < MIN_FOR_A_TREND && `; no trend shown under ${MIN_FOR_A_TREND}`}
      </h3>
      {report.posted_drafts.length > 0 && (
        <ul className="report-pairs mono">
          {report.posted_drafts.map((draft) => (
            <li key={draft.draft_id} title={draft.text}>
              {draft.score.toFixed(1)} → {count(draft.views_2h)} at 2 h · {count(draft.views_24h)} at 24 h
            </li>
          ))}
        </ul>
      )}
      <p className="mono muted">
        X reads {reads.total} of {report.read_limit} in 24 h · {reads.in_tab} in a tab · {reads.walls === 0 ? "no walls" : `${reads.walls} ${reads.walls === 1 ? "wall" : "walls"}`}
      </p>
    </section>
  );
}
