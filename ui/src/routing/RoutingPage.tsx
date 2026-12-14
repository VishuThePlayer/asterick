import { useQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import { useEffect, useMemo, useReducer, useState } from "react";

import { api, type Job, type RoutingState } from "../api";
import { Accordion } from "../kit/arc/Accordion";
import { Alert } from "../kit/arc/Alert";
import { modelName } from "../modelNames";
import { Button } from "../ui/Button";
import { SkeletonList } from "../ui/Skeleton";
import { dirty, reduce, routeOf, stale, start, type Routes } from "./draft";
import { HistorySheet } from "./HistorySheet";
import { JobCard } from "./JobCard";
import { LocalSwitch } from "./LocalSwitch";
import { PresetBar } from "./PresetBar";
import { SuggestionStrip } from "./SuggestionStrip";
import { JOB_ORDER, JOB_WORDS, LOCKED_JOBS } from "./words";
import "./routing.css";

const serverRoutes = (state: RoutingState): Routes => Object.fromEntries(state.jobs.map((route) => [route.job, route.steps.map((step) => step.step)]));

/** Settings, Routing: the order each job tries its models, changed here without a restart. */
export function RoutingPage() {
  const query = useQuery({ queryKey: ["routing"], queryFn: api.routing.state, refetchInterval: 15_000 });
  const state = query.data;
  const [draft, dispatch] = useReducer(reduce, undefined, () => start(0, {}));
  const [historyOpen, setHistoryOpen] = useState(false);
  const [said, setSaid] = useState("");

  // The server's routes come in on every load and every routing_changed event; an open edit is kept.
  useEffect(() => {
    if (state) dispatch({ type: "synced", revision: state.revision, server: serverRoutes(state) });
  }, [state]);

  const byJob = useMemo(() => new Map((state?.jobs ?? []).map((route) => [route.job, route])), [state]);

  if (query.isPending) return <SkeletonList rows={4} height={180} />;
  if (!state) return <Alert tone="danger" title="The routes could not be read">{query.error?.message}</Alert>;

  const card = (job: Job) => {
    const route = byJob.get(job);
    if (!route) return null;
    const edited = dirty(draft, job);
    return (
      <JobCard
        key={job}
        route={route}
        // The server's order until there is an edit, so the first paint is never an empty ladder.
        steps={edited ? routeOf(draft, job) : route.steps.map((step) => step.step)}
        dirty={edited}
        stale={stale(draft, state.revision)}
        base={edited ? draft.base : state.revision}
        dispatch={dispatch}
        announce={setSaid}
      />
    );
  };

  return (
    <section className="settings-part routing" aria-labelledby="routing-title">
      <header className="routing-head">
        <h2 id="routing-title" className="section-title">
          Routing
        </h2>
        <div className="routing-controls">
          <LocalSwitch state={state} />
          <Button variant="ghost" size="sm" icon={History} onClick={() => setHistoryOpen(true)}>
            History
          </Button>
        </div>
      </header>
      <p className="quiet">The order each job tries its models. The first one that can take the work does. Changes apply at once, with no restart, and the settings file is never rewritten.</p>
      {state.local_off && (
        <Alert tone="warning" title="The local model is out of every route">
          No route calls it until you turn it back on. Work that may not leave this machine waits.
        </Alert>
      )}
      {state.boot_notes.map((note) => (
        <Alert key={note} tone="warning" title="A change was set aside at start">
          {note}
        </Alert>
      ))}
      <PresetBar state={state} />
      <SuggestionStrip revision={state.revision} />
      <div className="route-cards">{JOB_ORDER.map(card)}</div>
      <Accordion
        className="route-locked"
        label="Stays on this machine"
        items={[
          {
            id: "locked",
            title: "Stays on this machine",
            meta: `${LOCKED_JOBS.length} jobs`,
            content: (
              <dl className="route-locked-list">
                {LOCKED_JOBS.map((job) => (
                  <div key={job}>
                    <dt>{JOB_WORDS[job].title}</dt>
                    <dd>
                      {(byJob.get(job)?.steps ?? []).map((step) => modelName(step.step)).join(", ")} · {JOB_WORDS[job].line}
                    </dd>
                  </div>
                ))}
              </dl>
            ),
          },
        ]}
      />
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
      <HistorySheet open={historyOpen} onClose={() => setHistoryOpen(false)} state={state} />
    </section>
  );
}
