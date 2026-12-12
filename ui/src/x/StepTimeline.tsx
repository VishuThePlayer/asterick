import { Check, CornerDownRight, Minus, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { Step, StepKind, StepState } from "../api";
import { servedBy } from "./models";

const LABEL: Record<StepKind, string> = {
  read: "Read", vision: "Vision", writer: "Writer", checks: "Checks", review: "Reviewer",
  reader: "Checked", action: "Action", pause: "Paused", outcome: "Outcome",
};
/** A shape per state, so colour is never the only signal. Waiting is the empty ring. */
const MARK: Record<StepState, ReactNode> = { ok: <Check />, failed: <X />, skipped: <Minus />, waiting: null };

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

type Round = { key: string; n: number; steps: Step[] };

/** Steps outside a round stand alone; the rounds between them become one block. */
function blocks(steps: Step[]): (Step | Round[])[] {
  const out: (Step | Round[])[] = [];
  for (const step of steps) {
    if (step.round === null) {
      out.push(step);
      continue;
    }
    const last = out[out.length - 1];
    let rounds: Round[];
    if (Array.isArray(last)) rounds = last;
    else {
      rounds = [];
      out.push(rounds);
    }
    const key = `${step.run}:${step.round}`;
    const round = rounds.find((other) => other.key === key);
    if (round) round.steps.push(step);
    else rounds.push({ key, n: step.round, steps: [step] });
  }
  return out;
}

const failedIn = (round: Round) => round.steps.find((step) => step.state === "failed");

type Props = { steps: Step[]; /** What the round that passed led to: "sent", "scheduled", "kept". */ verdict?: string };

/** The work done for one post, oldest first: each step, who served it, and each write round. */
export function StepTimeline({ steps, verdict = "passed" }: Props) {
  if (steps.length === 0) return <p className="quiet">No work was recorded for this post.</p>;
  return (
    <ol className="steps" aria-label="Work done for this post">
      {blocks(steps).map((block) =>
        Array.isArray(block) ? <Rounds key={block[0]?.key} rounds={block} verdict={verdict} /> : <StepRow key={block.id} step={block} />,
      )}
    </ol>
  );
}

/** What a failed check says in plain words; the check's own key is for the log, not the screen. */
const WHY: Record<string, string> = {
  adds_something: "adds nothing new",
  varied_opener: "opener repeats",
  house_rules: "breaks a house rule",
  not_a_copy: "too close to a past post",
  duplicate: "says what another post did",
  claims_verified: "a claim is not in the source",
  numbers_in_source: "a number is not in the source",
  not_sensitive: "the post is a touchy one",
  understood: "could not see the whole post",
  clean: "odd characters",
  judge_fits: "does not fit the post",
  judge_noise: "reads as noise",
  fresh: "the post is too old",
  rested: "too soon after the last one",
};
/** "no model free to check it" when the checker gave no key; the key in plain words when it did. */
const whyFailed = (step: Step) => (step.fail ? (WHY[step.fail] ?? step.fail.replaceAll("_", " ")) : step.kind === "reader" ? "no model free to check it" : LABEL[step.kind].toLowerCase());

/** "Try 1: opener repeats · Try 2: adds nothing new · Try 3: sent": failed tries closed, the one that passed open. */
function Rounds({ rounds, verdict }: { rounds: Round[]; verdict: string }) {
  const last = rounds[rounds.length - 1];
  const [open, setOpen] = useState<string | null>(last && !failedIn(last) ? last.key : null);
  // One round that passed needs no chips: its steps are the story.
  if (rounds.length === 1 && last && !failedIn(last)) return <>{last.steps.map((step) => <StepRow key={step.id} step={step} />)}</>;
  const shown = rounds.find((round) => round.key === open);

  return (
    <li className="step" data-state={last && failedIn(last) ? "failed" : "ok"}>
      <span className="step-mark" aria-hidden="true">{last && failedIn(last) ? <X /> : <Check />}</span>
      <span className="step-kind">Rounds</span>
      <span className="step-time mono" />
      <div className="step-body">
        <div className="round-chips">
          {rounds.map((round) => {
            const failed = failedIn(round);
            return (
              <button key={round.key} type="button" className="round-chip" data-state={failed ? "failed" : "ok"} aria-expanded={round.key === open} title={failed?.summary} onClick={() => setOpen(round.key === open ? null : round.key)}>
                {failed ? <X aria-label="failed" /> : <Check aria-label="passed" />}
                Try {round.n}: {failed ? whyFailed(failed) : verdict}
              </button>
            );
          })}
        </div>
        {shown && (
          <ol className="steps round-steps" aria-label={`Try ${shown.n}`}>
            {shown.steps.map((step) => <StepRow key={step.id} step={step} openLines />)}
          </ol>
        )}
      </div>
    </li>
  );
}

function StepRow({ step, openLines = false }: { step: Step; openLines?: boolean }) {
  const served = step.calls.filter((call) => call.outcome === "ok");
  const models = [...new Set(served.map(servedBy))];
  const seconds = served.reduce((sum, call) => sum + call.ms, 0) / 1000;
  return (
    <li className="step" data-state={step.state}>
      <span className="step-mark" aria-hidden="true">{MARK[step.state]}</span>
      <span className="step-kind">{LABEL[step.kind]}</span>
      <span className="step-time mono">{step.at ? clock(step.at) : ""}</span>
      <div className="step-body">
        <span className="step-summary">
          {step.summary}
          {step.fail && <code>{step.fail}</code>}
        </span>
        {step.fallbacks.map((text) => (
          <span key={text} className="step-fallback">
            <CornerDownRight aria-hidden="true" />
            {text}
          </span>
        ))}
        {models.length > 0 && <span className="step-model mono">{models.join(", ")} · {seconds.toFixed(1)} s</span>}
        {step.lines.length > 0 && (
          <details className="step-lines" open={openLines}>
            <summary className="mono">{step.lines.length === 1 ? "1 detail" : `${step.lines.length} details`}</summary>
            <ul>
              {step.lines.map((line, index) => (
                <li key={index} data-ok={line.ok === null ? undefined : String(line.ok)}>
                  <span className="mono">{line.label}</span> {line.text}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </li>
  );
}
