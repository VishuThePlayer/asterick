import { Check, CornerDownRight, Minus, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { Step, StepKind, StepState } from "../api";
import { Timeline, type TimelineEvent } from "../kit/arc/Timeline";
import { servedBy } from "./models";
import { friendlyIds } from "../modelNames";

const LABEL: Record<StepKind, string> = {
  read: "Read", vision: "Vision", writer: "Writer", checks: "Checks", review: "Reviewer",
  reader: "Checked", action: "Action", pause: "Paused", outcome: "Outcome",
};
/** A shape per state on the line, so colour is never the only signal. Waiting is the empty ring. */
const MARK: Record<StepState, ReactNode> = { ok: <Check />, failed: <X />, skipped: <Minus />, waiting: <i className="step-ring" /> };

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
  const events = blocks(steps).flatMap((block) => {
    if (!Array.isArray(block)) return [stepEvent(block)];
    // One round that passed needs no chips: its steps are the story.
    const only = block.length === 1 ? block[0] : undefined;
    return only && !failedIn(only) ? only.steps.map(stepEvent) : [roundsEvent(block, verdict)];
  });
  return <StepList label="Work done for this post" events={events} />;
}

/** Steps on Arc's timeline, in the order they ran: the clock at the row's end, and a step with details opens in place. */
function StepList({ label, events, open = [] }: { label: string; events: TimelineEvent[]; open?: string[] }) {
  return <Timeline className="steps" role="group" label={label} now={0} order="given" days={false} time="clock" defaultExpanded={open} events={events} />;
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

/** The rounds between two plain steps, as one row of the timeline. */
function roundsEvent(rounds: Round[], verdict: string): TimelineEvent {
  const last = rounds[rounds.length - 1];
  const failed = last ? failedIn(last) : undefined;
  return {
    id: `rounds:${rounds[0]?.key ?? ""}`,
    at: null,
    tone: failed ? "danger" : "neutral",
    marker: failed ? <X /> : <Check />,
    content: <Rounds rounds={rounds} verdict={verdict} />,
  };
}

/** "Try 1: opener repeats · Try 2: adds nothing new · Try 3: sent": failed tries closed, the one that passed open. */
function Rounds({ rounds, verdict }: { rounds: Round[]; verdict: string }) {
  const last = rounds[rounds.length - 1];
  const [open, setOpen] = useState<string | null>(last && !failedIn(last) ? last.key : null);
  const shown = rounds.find((round) => round.key === open);

  return (
    <div className="step-line">
      <span className="step-kind">Rounds</span>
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
          <div className="round-steps">
            <StepList key={shown.key} label={`Try ${shown.n}`} events={shown.steps.map(stepEvent)} open={shown.steps.filter((step) => step.lines.length > 0).map((step) => String(step.id))} />
          </div>
        )}
      </div>
    </div>
  );
}

function stepEvent(step: Step): TimelineEvent {
  const served = step.calls.filter((call) => call.outcome === "ok");
  const models = [...new Set(served.map(servedBy))];
  const seconds = served.reduce((sum, call) => sum + call.ms, 0) / 1000;
  return {
    id: String(step.id),
    at: step.at,
    tone: step.state === "failed" ? "danger" : "neutral",
    marker: MARK[step.state],
    content: (
      <div className="step-line" data-state={step.state}>
        <span className="step-kind">{LABEL[step.kind]}</span>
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
          {models.length > 0 && (
            <span className="step-model">
              {models.join(", ")} · {seconds.toFixed(1)} s
            </span>
          )}
        </div>
        {step.lines.length > 0 && <span className="step-count">{step.lines.length === 1 ? "1 detail" : `${step.lines.length} details`}</span>}
      </div>
    ),
    detail:
      step.lines.length > 0
        ? () => (
            <ul className="step-lines">
              {step.lines.map((line, index) => (
                <li key={index} data-ok={line.ok === null ? undefined : String(line.ok)}>
                  <span className="step-lines-label">{line.label}</span> {friendlyIds(line.text)}
                </li>
              ))}
            </ul>
          )
        : undefined,
  };
}
