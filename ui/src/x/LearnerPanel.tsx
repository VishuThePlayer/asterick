import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api, type EvalRun, type LedgerRow, type Rule } from "../api";
import { ago } from "../format";
import { Button } from "../ui/Button";

const VERDICT: Record<NonNullable<EvalRun["verdict"]>, string> = {
  pass: "The new profile won, so it is live.",
  fail: "The new profile did not win, so the old prompts stay.",
  waiting: "No cloud judge answered, so the test is waiting.",
  error: "The test stopped with an error.",
};

const MODE: Record<NonNullable<Rule["mode"]>, string> = { off: "allowed", warn: "noted only", block: "blocked" };

/** What the learner knows of how you write: your voice profile and how it was tested, the defaults your posts support, and what changed. */
export function LearnerPanel() {
  const queryClient = useQueryClient();
  const learner = useQuery({
    queryKey: ["learner"],
    queryFn: api.learner,
    refetchInterval: (query) => (query.state.data?.running ? 5000 : 60_000),
  });
  const ledger = useQuery({ queryKey: ["ledger"], queryFn: api.ledger, refetchInterval: 30_000 });
  const test = useMutation({
    mutationFn: api.runEval,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["learner"] }),
  });

  const state = learner.data;
  if (!state) return null;
  const shown = state.live ?? state.candidate;
  const run = state.last_run;

  return (
    <section className="learned-section">
      <h2 className="section-title">Your voice</h2>
      <p className="quiet">
        Measured from {state.posts} of your own posts ({state.settled} settled). Drafts follow it only after it beats the old
        prompts on a test.
      </p>
      {shown ? (
        <>
          <p className="mono">{state.live ? "Live" : "Waiting for its test"} · built {ago(shown.built_at)}</p>
          <pre className="voice-profile">{shown.text}</pre>
        </>
      ) : (
        <p className="quiet">Not built yet. It needs 10 of your posts measured.</p>
      )}
      {run && (
        <p className="quiet">
          {run.verdict ? VERDICT[run.verdict] : "Running."} New {run.wins_b}, old {run.wins_a}, tied {run.ties}.
          {run.results?.summary?.reasons?.map((reason) => <span key={reason} className="mono"> {reason}.</span>)}
        </p>
      )}
      {state.waiting && (
        <div>
          <Button size="sm" loading={test.isPending || state.running} onClick={() => test.mutate()}>
            {state.running ? "Testing…" : "Test it now"}
          </Button>
        </div>
      )}
      {test.error && <p className="error">{test.error.message}</p>}

      {state.house.length > 0 && (
        <>
          <h2 className="section-title">Style defaults from your posts</h2>
          <ul className="rule-list">
            {state.house.filter((rule) => rule.status !== "archived").map((rule) => (
              <li key={rule.id} className="rule">
                <div className="rule-main">
                  <span>{rule.text}</span>
                  <span className="mono">
                    {rule.mode ? MODE[rule.mode] : ""} · {rule.status === "active" ? "in use" : "waiting for the test"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {ledger.data && ledger.data.length > 0 && (
        <>
          <h2 className="section-title">What changed</h2>
          <ul className="rule-list">
            {ledger.data.map((row) => (
              <LedgerLine key={row.id} row={row} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function LedgerLine({ row }: { row: LedgerRow }) {
  const refused = row.outcome === "refused";
  return (
    <li className={`rule ${refused ? "off" : ""}`}>
      <div className="rule-main">
        <span>{row.after ?? row.before ?? row.op}</span>
        <span className="mono">
          {refused ? `refused (${row.reason})` : row.op} · {row.actor} · {ago(row.at)}
        </span>
      </div>
    </li>
  );
}
