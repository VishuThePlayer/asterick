import { useQuery } from "@tanstack/react-query";

import { api } from "../api";

/** "Formats that work": shapes of post doing well on his home feed, against each author's median, and how they do for him. */
export function FormatsPanel() {
  const library = useQuery({ queryKey: ["format-library"], queryFn: api.formatLibrary, refetchInterval: 300_000 });
  const data = library.data;
  if (library.error) return <p className="error">{library.error.message}</p>;
  if (!data) return null;
  const overall = data.formats.filter((stat) => stat.topic === "all");
  return (
    <section className="learned-section" aria-label="Formats that work">
      <h3 className="section-title">Formats that work</h3>
      <p className="quiet">
        From posts read in the last 30 days: each format's median views over its author's own median. Shapes only; the writers never reuse words or pictures. Per-topic numbers decide what a draft is shown.
      </p>
      {overall.length === 0 ? (
        <p className="quiet">Not enough posts yet. The feed reader adds more every few minutes.</p>
      ) : (
        <table className="an-table formats">
          <thead>
            <tr>
              <th scope="col">Format</th>
              <th scope="col">Median lift</th>
              <th scope="col">Posts</th>
              <th scope="col">5x or more</th>
              <th scope="col">Yours</th>
              <th scope="col">Example</th>
            </tr>
          </thead>
          <tbody>
            {overall.map((stat) => {
              const example = stat.examples[0];
              return (
                <tr key={stat.format}>
                  <th scope="row">{stat.format}</th>
                  <td>{stat.median_lift.toFixed(1)}x</td>
                  <td>{stat.posts}</td>
                  <td>{stat.outliers}</td>
                  <td title="his posts in this format and their median standing among his posts">
                    {stat.own_posts > 0 ? `${stat.own_posts} at ${stat.own_median_pct?.toFixed(0) ?? "–"}/100` : "–"}
                  </td>
                  <td className="truncate">
                    {example && (
                      <a className="link" href={`https://x.com/i/status/${example[0]}`} target="_blank" rel="noreferrer">
                        @{example[1]} ({example[3].toFixed(0)}x): {example[2]}
                      </a>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {data.named.length > 0 && (
        <details>
          <summary className="mono">Formats a model named from outlier posts ({data.named.length})</summary>
          <ul className="ship-list">
            {data.named.map((named) => (
              <li key={named.post_id} className="ship-row">
                <span className="mono">{(named.views / Math.max(1, named.author_median)).toFixed(0)}x</span>
                <span>
                  {named.breakdown.hook}: {named.breakdown.structure}
                  {named.breakdown.images && named.breakdown.images !== "none" ? `; media: ${named.breakdown.images}` : ""}
                </span>
                <a className="link mono" href={`https://x.com/i/status/${named.post_id}`} target="_blank" rel="noreferrer">
                  @{named.handle}
                </a>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
