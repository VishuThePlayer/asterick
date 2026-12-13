import { useQuery } from "@tanstack/react-query";

import { api, type KeyUsage, type ModelUsage, type ProviderUsage } from "../api";
import { ago, count, timeLeft } from "../format";
import { useNow } from "../jobs/hooks";
import { Accordion } from "../kit/arc/Accordion";
import { Alert } from "../kit/arc/Alert";
import { Meter } from "../kit/arc/Meter";
import { Progress } from "../kit/arc/Progress";
import { Button } from "../ui/Button";
import { DataTable, type Column } from "../ui/DataTable";
import { Skeleton } from "../ui/Skeleton";

/** The work people ask about first; the rest folds away. */
const MAIN_WORK: Record<string, string> = {
  chat: "Chat",
  post: "Posts",
  reply: "Replies",
  quote: "Quotes",
  learn: "Learning from your decisions",
  study: "Studying your posts",
  vision: "Reading images",
};

const OTHER_WORK: Record<string, string> = {
  check: "Second reader (autopilot)",
  other: "Anything else",
};

/** After a 429 the router leaves a model alone this long; the server uses the same number. */
const COOLDOWN_MS = 60_000;

/** "relay:fast" → "Relay fast", "gemini:gemini-3.5-flash" → "gemini-3.5-flash", "glm" → "GLM, local". */
function modelName(step: string): string {
  if (step === "glm") return "GLM, local";
  const [provider, ...rest] = step.split(":");
  const model = rest.join(":");
  if (provider === "relay") return `Relay ${model}`;
  if (provider === "groq") return `Groq ${model}`;
  return model || step;
}

/** Why a model cannot take work now, by the same tests the router makes. A model that is ready gets no label: the normal state is not printed. */
function modelState(row: ModelUsage, now: number): { label: string; tone: StateTone } | null {
  if (!row.key_set) return { label: "No key", tone: "attention" };
  const limit = row.limit;
  if (limit && limit.rpd > 0 && row.requests >= limit.rpd) return { label: "Used up for today", tone: "danger" };
  if (row.last_rate_limit && now - new Date(row.last_rate_limit).getTime() < COOLDOWN_MS) return { label: "Cooling down after a 429", tone: "attention" };
  if (limit && limit.rpm > 0 && row.requests_minute >= limit.rpm) return { label: "Minute limit reached", tone: "attention" };
  return null;
}

type StateTone = "attention" | "danger";

/** A state that is not the normal one: a shape and a word. A cross is "cannot take work", a diamond is "rests, and comes back by itself". */
function State({ tone, title, children }: { tone: StateTone; title?: string; children: string }) {
  return (
    <span className="quota-state" data-tone={tone} title={title}>
      <i aria-hidden="true" />
      {children}
    </span>
  );
}

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Refused, resting after a 429 (and until when), or ready. */
function KeyState({ row, now }: { row: KeyUsage; now: number }) {
  if (row.refused) {
    return (
      <State tone="danger" title={row.refused}>
        Refused
      </State>
    );
  }
  const resting = row.cooling.filter((cooling) => new Date(cooling.until).getTime() > now);
  if (resting.length === 0) return null;
  const until = resting.reduce((latest, cooling) => (cooling.until > latest ? cooling.until : latest), resting[0]?.until ?? "");
  return (
    <State tone="attention" title={resting.map((cooling) => `${cooling.model} until ${clockTime(cooling.until)}`).join(", ")}>
      {`Resting until ${clockTime(until)}`}
    </State>
  );
}

type Route = ProviderUsage["routes"][number];

function RouteRows({ routes, names, served }: { routes: Route[]; names: Record<string, string>; served: ProviderUsage["by_task"] }) {
  return (
    <dl className="route-list">
      {routes.map((route) => {
        const today = served.filter((row) => row.task === route.task);
        const [first, ...fallbacks] = route.steps;
        return (
          <div key={route.task} className="route">
            <dt>
              {names[route.task] ?? route.task}
              {!route.public && <span title="Never leaves this computer">stays local</span>}
            </dt>
            <dd>
              <strong>{first ? modelName(first) : "–"}</strong>
              {fallbacks.length > 0 && <span>, then {fallbacks.map(modelName).join(", then ")}</span>}
              {today.length > 0 && <span className="route-today">Today: {today.map((row) => `${row.provider === "glm" ? "GLM" : row.model.replace(" > ", " → ")} ${row.requests}`).join(" · ")}</span>}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/** Which model does each kind of work, and how much of each model's free quota is left today. */
/** `withKeys` off leaves out the table of keys, for a screenshot that may be posted. */
export function Providers({ withKeys = true }: { withKeys?: boolean } = {}) {
  const usage = useQuery({ queryKey: ["provider-usage"], queryFn: api.providerUsage, refetchInterval: 10_000 });
  const now = useNow();
  const data = usage.data;
  const routes = data?.routes ?? [];
  const search = useQuery({ queryKey: ["searches"], queryFn: api.searches, refetchInterval: 60_000 }).data;

  const columns: Column<ModelUsage>[] = [
    { key: "model", header: "Model", grow: true, cell: (row) => modelName(row.provider === "glm" ? "glm" : `${row.provider}:${row.model}`) },
    {
      key: "left",
      header: "Left today",
      numeric: true,
      cell: (row) =>
        row.local || !row.limit?.rpd ? (
          <span className="quota-none">no limit</span>
        ) : (
          <span className="quota-left">
            <Progress
              value={row.requests}
              max={row.limit.rpd}
              label={`${modelName(`${row.provider}:${row.model}`)}: used today`}
              valueText={`${row.requests} of ${row.limit.rpd} used`}
              tone={row.requests >= row.limit.rpd ? "danger" : "quiet"}
            />
            {count(Math.max(0, row.limit.rpd - row.requests))} of {count(row.limit.rpd)}
          </span>
        ),
    },
    { key: "used", header: "Asked today", numeric: true, cell: (row) => count(row.requests) },
    { key: "errors", header: "Failed", numeric: true, cell: (row) => (row.errors > 0 ? count(row.errors) : "–") },
    {
      key: "state",
      header: "Now",
      cell: (row) => {
        const state = modelState(row, now);
        if (!state) return null;
        return (
          <State tone={state.tone} title={row.last_rate_limit ? `Last 429 ${ago(row.last_rate_limit, now)}` : undefined}>
            {state.label}
          </State>
        );
      },
    },
  ];

  const other = routes.filter((route) => !(route.task in MAIN_WORK));

  return (
    <div className="providers">
      <section className="settings-part">
        <h3 className="section-title">Who does what</h3>
        <p className="quiet">Each kind of work tries these in order and moves on when one is busy or down.</p>
        <Alert tone="danger" open={usage.isError} title="The routes could not be read." action={<RetryButton onClick={() => void usage.refetch()} />} />
        {usage.isLoading && (
          <div className="route-list" aria-busy="true" aria-label="Loading">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="route">
                <Skeleton width={96} height={14} />
                <Skeleton width="85%" height={14} />
              </div>
            ))}
          </div>
        )}
        <RouteRows routes={routes.filter((route) => route.task in MAIN_WORK)} names={MAIN_WORK} served={data?.by_task ?? []} />
        {other.length > 0 && (
          <Accordion className="route-more" label="Other work" items={[{ id: "other", title: "Other work", meta: other.length, content: <RouteRows routes={other} names={OTHER_WORK} served={data?.by_task ?? []} /> }]} />
        )}
      </section>

      <section className="settings-part">
        <h3 className="section-title">Quota today</h3>
        <p className="quiet">{data ? `Daily counts reset in ${timeLeft(data.resets_at, now)}, at midnight US Pacific.` : "Reading the counts…"}</p>
        <DataTable
          label="Quota today"
          columns={columns}
          rows={data?.models}
          rowKey={(row) => `${row.provider}:${row.model}`}
          loading={usage.isLoading}
          error={usage.isError ? "Could not load usage." : null}
          onRetry={() => void usage.refetch()}
          empty="Nothing has been asked of a model yet."
          compact
        />
        {withKeys && data?.keys && data.keys.length > 0 && (
          <DataTable
            label="Keys today"
            columns={[
              { key: "key", header: "Key", grow: true, cell: (row) => <code>{row.key}</code> },
              { key: "used", header: "Asked today", numeric: true, cell: (row) => count(row.requests) },
              { key: "errors", header: "Failed", numeric: true, cell: (row) => (row.errors > 0 ? count(row.errors) : "–") },
              { key: "state", header: "Now", cell: (row) => <KeyState row={row} now={now} /> },
            ]}
            rows={data.keys}
            rowKey={(row) => row.key}
            empty="No keys are set."
            compact
          />
        )}
      </section>

      {search && (
        <section className="settings-part">
          <h3 className="section-title">X search with xAI</h3>
          <p className="quiet">The second way to run saved searches (the first goes through your browser). xAI bills every post it fetches, so a daily cap holds it.</p>
          <p className="xai-line">
            <Meter segments={[{ id: "posts", label: "posts", value: search.xai.posts_today }]} limit={search.xai.daily_post_cap} label="posts fetched in the last 24 h" />
            {search.xai.profiles_today > 0 && <span>{count(search.xai.profiles_today)} profiles</span>}
            <span>{search.xai.model}</span>
            {search.xai.key_set ? (
              <span>
                <code>{search.xai.key_env}</code> is set
              </span>
            ) : (
              <State tone="attention">{`${search.xai.key_env} is not set`}</State>
            )}
          </p>
          {!search.xai.key_set && (
            <p className="quiet">
              Off until a key is set: create one at console.x.ai (it needs a payment method), save it as the user environment variable <code>{search.xai.key_env}</code>, and restart Asterick.
              {search.watch.backend === "xai" ? " Searches are off meanwhile." : " Searches use your browser until then."}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <Button size="sm" variant="ghost" onClick={onClick}>
      Try again
    </Button>
  );
}
