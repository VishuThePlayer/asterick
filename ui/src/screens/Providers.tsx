import { useQuery } from "@tanstack/react-query";

import { api, type ModelUsage, type ProviderUsage } from "../api";
import { ago, count, timeLeft } from "../format";
import { useNow } from "../jobs/hooks";
import { Chip } from "../ui/Chip";
import { DataTable, type Column } from "../ui/DataTable";

const PROVIDER_NAME = { glm: "GLM, local", gemini: "Gemini", groq: "Groq", relay: "Relay" } as const;

type TaskRow = ProviderUsage["by_task"][number];

function groupByTask(rows: TaskRow[]): Record<string, TaskRow[]> {
  const groups: Record<string, TaskRow[]> = {};
  for (const row of rows) (groups[row.task] ??= []).push(row);
  return groups;
}

/** Today's use of each model, who served each kind of work, and the routes. The daily counters reset at midnight US Pacific. */
export function Providers() {
  const usage = useQuery({ queryKey: ["provider-usage"], queryFn: api.providerUsage, refetchInterval: 10_000 });
  const now = useNow();
  const data = usage.data;

  const columns: Column<ModelUsage>[] = [
    { key: "model", header: "Model", grow: true, cell: (row) => (
      <span>
        {PROVIDER_NAME[row.provider]} <span className="mono">{row.model}</span>
        {!row.key_set && <> <Chip tone="attention" title="The environment variable for this key is not set, so it is skipped">no key</Chip></>}
      </span>
    ) },
    { key: "requests", header: "Requests today", numeric: true, cell: (row) => (row.local || !row.limit?.rpd ? count(row.requests) : `${count(row.requests)} of ${count(row.limit.rpd)}`) },
    { key: "tokens", header: "Tokens in / out", numeric: true, cell: (row) => `${count(row.tokens_in)} / ${count(row.tokens_out)}` },
    { key: "errors", header: "Errors", numeric: true, cell: (row) => count(row.errors) },
    { key: "limited", header: "Last 429", cell: (row) => (row.last_rate_limit ? ago(row.last_rate_limit, now) : "–") },
    { key: "reset", header: "Daily reset", cell: (row) => (row.local ? <Chip tone="muted">free, local</Chip> : data ? `in ${timeLeft(data.resets_at, now)}` : "–") },
  ];

  return (
    <div className="providers">
      <DataTable
        label="Model usage today"
        columns={columns}
        rows={data?.models}
        rowKey={(row) => `${row.provider}:${row.model}`}
        loading={usage.isLoading}
        error={usage.isError ? "Could not load usage." : null}
        onRetry={() => void usage.refetch()}
        empty="Nothing has been asked of a model yet."
        compact
      />
      <p className="quiet">Limits are ones Asterick holds itself to, set in [providers] in asterick.toml. It waits before it reaches them and tries the next provider on a 429, a 5xx or a timeout.</p>

      <h3 className="section-title">Who served what today</h3>
      {data && data.by_task.length === 0 ? (
        <p className="quiet">Nothing yet.</p>
      ) : (
        <dl className="settings-list">
          {Object.entries(groupByTask(data?.by_task ?? [])).map(([task, rows]) => (
            <div key={task} className="settings-row">
              <dt>{task}</dt>
              <dd>{rows.map((row) => `${row.provider === "glm" ? "GLM" : row.model} ${row.requests}`).join(" · ")}</dd>
            </div>
          ))}
        </dl>
      )}

      <h3 className="section-title">Routes</h3>
      <dl className="settings-list">
        {(data?.routes ?? []).map((route) => (
          <div key={route.task} className="settings-row">
            <dt>
              {route.task} {!route.public && <Chip tone="muted" title="Private: stays on the local model">private</Chip>}
            </dt>
            <dd className="mono">{route.steps.join(" → ")}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
